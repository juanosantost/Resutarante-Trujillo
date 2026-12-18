/**
 * Importador manual bajo demanda desde Firestore hacia Cloud SQL (PostgreSQL).
 * - Intenta leer desde Firestore en la nube (getDocsFromServer).
 * - Si la cuota diaria de Firestore está agotada (429 / resource-exhausted), rescata
 *   automáticamente todos los registros guardados en el caché local IndexedDB del dispositivo
 *   (getDocsFromCache), normalizando Timestamps y limpiando registros semilla demo al importar.
 */

import {
  collection as fsCollection,
  getDocsFromCache as fsGetDocsFromCache,
  getDocsFromServer as fsGetDocsFromServer,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { getLegacyFirestoreDb } from './firebase';
import { ALLOWED_COLLECTIONS } from '../utils/realtimeHub';
import {
  isFirestoreQuotaError,
  normalizeFirestoreDocument,
} from '../utils/firestoreImportUtils';
import { resolveAuthToken } from './sqlRealtimeClient';

export type FirestoreImportMode = 'auto' | 'server' | 'cache';

export interface FirestoreImportProgress {
  currentCollection: string;
  completedCollections: number;
  totalCollections: number;
  importedDocs: number;
  sourceLabel: 'nube' | 'cache_local';
  skippedCollections: string[];
}

export interface FirestoreImportSummary {
  totalImportedDocs: number;
  fromServerDocs: number;
  fromCacheDocs: number;
  collectionsWithData: Array<{ collection: string; count: number; source: 'nube' | 'cache_local' }>;
  failedCollections: Array<{ collection: string; error: string }>;
  quotaExceeded: boolean;
  upgradeUrl: string;
}

export function getFirestoreUpgradeUrl(): string {
  const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID || firebaseConfig.projectId;
  const dbId = import.meta.env.VITE_FIREBASE_DATABASE_ID || firebaseConfig.firestoreDatabaseId;
  return `https://console.firebase.google.com/project/${projectId}/firestore/databases/${dbId}/data?openUpgradeDialog=true`;
}

export async function importDataFromFirestoreToCloudSql(
  options?: {
    mode?: FirestoreImportMode;
    replaceSeed?: boolean;
    onProgress?: (progress: FirestoreImportProgress) => void;
  }
): Promise<FirestoreImportSummary> {
  const mode: FirestoreImportMode = options?.mode || 'auto';
  const replaceSeed = options?.replaceSeed !== false;
  const onProgress = options?.onProgress;

  const token = await resolveAuthToken();
  if (!token) {
    throw new Error('Debes iniciar sesión como administrador para importar datos.');
  }

  const totalCollections = ALLOWED_COLLECTIONS.length;
  let completedCollections = 0;
  let totalImportedDocs = 0;
  let fromServerDocs = 0;
  let fromCacheDocs = 0;
  const collectionsWithData: Array<{
    collection: string;
    count: number;
    source: 'nube' | 'cache_local';
  }> = [];
  const failedCollections: Array<{ collection: string; error: string }> = [];
  const skippedCollections: string[] = [];
  let quotaExceeded = false;
  let serverBlockedByQuota = mode === 'cache';
  let demoSeedPurged = false;

  const firestoreDb = getLegacyFirestoreDb();

  for (const colName of ALLOWED_COLLECTIONS) {
    onProgress?.({
      currentCollection: colName,
      completedCollections,
      totalCollections,
      importedDocs: totalImportedDocs,
      sourceLabel: serverBlockedByQuota ? 'cache_local' : 'nube',
      skippedCollections,
    });

    let docs: Array<{ id: string; data: Record<string, unknown> }> = [];
    let sourceUsed: 'nube' | 'cache_local' = serverBlockedByQuota ? 'cache_local' : 'nube';

    // 1. Intentar nube si no está bloqueada por cuota y el modo lo permite
    if (!serverBlockedByQuota && (mode === 'auto' || mode === 'server')) {
      try {
        const snap = await fsGetDocsFromServer(fsCollection(firestoreDb, colName));
        snap.forEach((docSnap) => {
          docs.push({
            id: docSnap.id,
            data: normalizeFirestoreDocument(docSnap.id, docSnap.data() as Record<string, unknown>),
          });
        });
        sourceUsed = 'nube';
      } catch (err) {
        if (isFirestoreQuotaError(err)) {
          quotaExceeded = true;
          serverBlockedByQuota = true;
          if (mode === 'server') {
            failedCollections.push({
              collection: colName,
              error: 'Cuota diaria de Firestore agotada',
            });
            break;
          }
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          skippedCollections.push(colName);
          failedCollections.push({ collection: colName, error: msg });
        }
      }
    }

    // 2. Respaldo inmediato desde el caché local IndexedDB del navegador (0 lecturas de cuota)
    if (docs.length === 0 && (mode === 'cache' || (mode === 'auto' && serverBlockedByQuota))) {
      try {
        const cacheSnap = await fsGetDocsFromCache(fsCollection(firestoreDb, colName));
        cacheSnap.forEach((docSnap) => {
          docs.push({
            id: docSnap.id,
            data: normalizeFirestoreDocument(docSnap.id, docSnap.data() as Record<string, unknown>),
          });
        });
        sourceUsed = 'cache_local';
      } catch {
        // Esta colección no tenía copia en caché local
      }
    }

    // 3. Subir a Cloud SQL PostgreSQL (limpiando registros semilla demo una sola vez al detectar datos reales)
    if (docs.length > 0) {
      if (replaceSeed && !demoSeedPurged) {
        await fetch('/api/db/purge-demo-seed', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
        }).catch(() => {});
        demoSeedPurged = true;
      }

      const res = await fetch('/api/db/import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          collection: colName,
          docs,
          replaceCollection: replaceSeed && sourceUsed === 'nube',
        }),
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        failedCollections.push({
          collection: colName,
          error: errJson?.error || `HTTP ${res.status}`,
        });
      } else {
        const result = (await res.json()) as { imported: number };
        const count = result.imported || docs.length;
        totalImportedDocs += count;
        if (sourceUsed === 'nube') {
          fromServerDocs += count;
        } else {
          fromCacheDocs += count;
        }
        collectionsWithData.push({ collection: colName, count, source: sourceUsed });
      }
    }

    completedCollections += 1;
  }

  onProgress?.({
    currentCollection: 'Completado',
    completedCollections,
    totalCollections,
    importedDocs: totalImportedDocs,
    sourceLabel: serverBlockedByQuota ? 'cache_local' : 'nube',
    skippedCollections,
  });

  return {
    totalImportedDocs,
    fromServerDocs,
    fromCacheDocs,
    collectionsWithData,
    failedCollections,
    quotaExceeded,
    upgradeUrl: getFirestoreUpgradeUrl(),
  };
}
