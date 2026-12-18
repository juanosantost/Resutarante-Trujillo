import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  setLogLevel,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

// Silenciar advertencias internas de Firestore SDK (usado únicamente en importación manual de respaldo)
setLogLevel('silent');

// Configuración híbrida: permite variables de entorno en Vercel (VITE_FIREBASE_*)
// con respaldo automático al archivo firebase-applet-config.json incluido en el repositorio
const resolvedFirebaseConfig = {
  ...firebaseConfig,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || firebaseConfig.projectId,
  appId: import.meta.env.VITE_FIREBASE_APP_ID || firebaseConfig.appId,
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || firebaseConfig.apiKey,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || firebaseConfig.authDomain,
  firestoreDatabaseId:
    import.meta.env.VITE_FIREBASE_DATABASE_ID || firebaseConfig.firestoreDatabaseId,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || firebaseConfig.storageBucket,
  messagingSenderId:
    import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || firebaseConfig.messagingSenderId,
};

// Inicializar la aplicación Firebase (autenticación Google)
const app = initializeApp(resolvedFirebaseConfig);

let legacyFirestoreInstance: Firestore | null = null;

// Inicialización diferida de Firestore conectada al caché IndexedDB persistente del navegador:
// 0 lecturas en la operación diaria sobre Cloud SQL, pero permite rescatar datos cacheados localmente
// o importar desde Firestore online cuando el administrador lo solicita.
export function getLegacyFirestoreDb(): Firestore {
  if (!legacyFirestoreInstance) {
    try {
      legacyFirestoreInstance = initializeFirestore(
        app,
        {
          localCache: persistentLocalCache({
            tabManager: persistentMultipleTabManager(),
          }),
        },
        resolvedFirebaseConfig.firestoreDatabaseId
      );
    } catch {
      legacyFirestoreInstance = getFirestore(app, resolvedFirebaseConfig.firestoreDatabaseId);
    }
  }
  return legacyFirestoreInstance;
}

export const auth = getAuth(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  let userId: string | null = null;
  let email: string | null = null;
  let emailVerified: boolean | null = null;
  let isAnonymous: boolean | null = null;
  let tenantId: string | null = null;
  let providerInfo: { providerId?: string | null; email?: string | null }[] = [];

  try {
    if (auth.currentUser) {
      userId = auth.currentUser.uid;
      email = auth.currentUser.email;
      emailVerified = auth.currentUser.emailVerified;
      isAnonymous = auth.currentUser.isAnonymous;
      tenantId = auth.currentUser.tenantId;
      providerInfo = auth.currentUser.providerData?.map((provider) => ({
        providerId: provider.providerId,
        email: provider.email,
      })) || [];
    }
  } catch (authErr) {
    console.warn('Auth info unavailable for Firestore error context:', authErr);
  }

  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId,
      email,
      emailVerified,
      isAnonymous,
      tenantId,
      providerInfo,
    },
    operationType,
    path,
  };
  console.warn('Firestore Operation Info: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Iniciar sesión con Google (proveedor oficial configurado por ProvisionFirebase)
export async function loginWithGoogle() {
  try {
    const provider = new GoogleAuthProvider();
    return await signInWithPopup(auth, provider);
  } catch (error) {
    console.warn('Error Google Sign In:', error);
    throw error;
  }
}

export async function logoutUser() {
  try {
    return await signOut(auth);
  } catch (err) {
    console.warn('Logout warning:', err);
  }
}

// Helper para sanitizar objetos antes de enviarlos a Firestore (remueve campos undefined)
export function sanitizeFirestoreData<T>(data: T): T {
  if (data === null || data === undefined) {
    return data;
  }
  if (Array.isArray(data)) {
    return data
      .filter((item) => item !== undefined)
      .map((item) => sanitizeFirestoreData(item)) as unknown as T;
  }
  if (typeof data === 'object' && !(data instanceof Date)) {
    const cleaned: Record<string, any> = {};
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined) {
        cleaned[key] = sanitizeFirestoreData(value);
      }
    }
    return cleaned as T;
  }
  return data;
}

// Validación de conexión ligera (evita lecturas innecesarias a Firestore en cada recarga)
export async function initializeAuthAndConnection() {
  return;
}

