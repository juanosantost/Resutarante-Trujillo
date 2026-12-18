/**
 * Cliente PostgreSQL + WebSocket en tiempo real para Sistema Colmena.
 * Expone una interfaz compatible con las consultas/suscripciones de la aplicación,
 * pero operando 100% sobre Cloud SQL (PostgreSQL) y WebSockets sin límites diarios de lectura.
 */

import { auth } from './firebase';
import {
  applyRealtimeCollectionEvent,
  QueryFilter,
  QueryOrderBy,
  RealtimeEvent,
  sanitizePayload,
  StoredDocument,
} from '../utils/realtimeHub';

const SESSION_TOKEN_KEY = 'colmena_sql_session_token';

export const db = { __engine: 'cloudsql-postgresql' } as const;

export interface CollectionRef {
  _kind: 'collection';
  collection: string;
}

export interface DocRef {
  _kind: 'doc';
  collection: string;
  id: string;
}

export type QueryConstraint =
  | { _constraint: 'where'; field: string; op: QueryFilter['op']; value: unknown }
  | { _constraint: 'orderBy'; field: string; direction: 'asc' | 'desc' }
  | { _constraint: 'limit'; count: number };

export interface QueryRef {
  _kind: 'query';
  collection: string;
  filters: QueryFilter[];
  orderBys: QueryOrderBy[];
  limit?: number;
}

export interface DocSnapshot<T = Record<string, any>> {
  id: string;
  exists: () => boolean;
  data: () => T | undefined;
  metadata: { fromCache: boolean; hasPendingWrites: boolean };
}

export interface QueryDocSnapshot<T = Record<string, any>> {
  id: string;
  exists: () => true;
  data: () => T;
}

export interface QuerySnapshot<T = Record<string, any>> {
  docs: QueryDocSnapshot<T>[];
  empty: boolean;
  size: number;
  forEach: (cb: (doc: QueryDocSnapshot<T>) => void) => void;
  metadata: { fromCache: boolean; hasPendingWrites: boolean };
}

// ============================================================================
// Manejo de Token de Sesión (HMAC Server Token + Firebase ID Token fallback)
// ============================================================================
export function getStoredSessionToken(): string | null {
  try {
    return localStorage.getItem(SESSION_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredSessionToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(SESSION_TOKEN_KEY, token);
    } else {
      localStorage.removeItem(SESSION_TOKEN_KEY);
    }
  } catch {
    // ignore storage errors
  }

  if (token) {
    realtimeConnection.ensureConnected();
  } else {
    realtimeConnection.disconnect();
  }
}

export async function resolveAuthToken(): Promise<string | null> {
  const stored = getStoredSessionToken();
  if (stored) return stored;
  try {
    if (auth.currentUser) {
      return await auth.currentUser.getIdToken();
    }
  } catch {
    // ignore auth token fetch errors
  }
  return null;
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const token = await resolveAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(url, {
    ...init,
    headers,
  });

  if (!res.ok) {
    let message = `Error HTTP ${res.status}`;
    try {
      const errBody = await res.json();
      if (errBody?.error) message = String(errBody.error);
    } catch {
      // ignore json parse errors
    }
    const err = new Error(message) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  return (await res.json()) as T;
}

// ============================================================================
// Hub WebSocket en Tiempo Real con Reconexión Automática y Re-sincronización
// ============================================================================
type EventListener = (event: RealtimeEvent) => void;
type ReconnectListener = () => void;

class RealtimeConnectionManager {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempt = 0;
  private isConnecting = false;
  private listeners = new Set<EventListener>();
  private reconnectListeners = new Set<ReconnectListener>();
  private hasConnectedOnce = false;

  public subscribeEvents(listener: EventListener): () => void {
    this.listeners.add(listener);
    this.ensureConnected();
    return () => {
      this.listeners.delete(listener);
    };
  }

  public subscribeReconnect(listener: ReconnectListener): () => void {
    this.reconnectListeners.add(listener);
    return () => {
      this.reconnectListeners.delete(listener);
    };
  }

  public emitLocalEvent(event: RealtimeEvent): void {
    this.listeners.forEach((fn) => {
      try {
        fn(event);
      } catch (err) {
        console.warn('Realtime subscriber callback error:', err);
      }
    });
  }

  public async ensureConnected(): Promise<void> {
    if (typeof window === 'undefined') return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    if (this.isConnecting) return;

    this.isConnecting = true;
    try {
      const token = await resolveAuthToken();
      if (!token) {
        this.isConnecting = false;
        return;
      }

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
      const socket = new WebSocket(wsUrl);
      this.ws = socket;

      socket.onopen = () => {
        this.isConnecting = false;
        this.reconnectAttempt = 0;
        const wasReconnect = this.hasConnectedOnce;
        this.hasConnectedOnce = true;

        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            try {
              socket.send(JSON.stringify({ type: 'ping' }));
            } catch {
              // ignore
            }
          }
        }, 25000);

        if (wasReconnect) {
          this.reconnectListeners.forEach((fn) => {
            try {
              fn();
            } catch {
              // ignore
            }
          });
        }
      };

      socket.onmessage = (msgEvent) => {
        try {
          const parsed = JSON.parse(String(msgEvent.data));
          if (
            parsed?.type === 'upsert' ||
            parsed?.type === 'delete' ||
            parsed?.type === 'refresh' ||
            parsed?.type === 'batch'
          ) {
            this.emitLocalEvent(parsed as RealtimeEvent);
          }
        } catch {
          // ignore malformed messages
        }
      };

      socket.onerror = () => {
        this.isConnecting = false;
      };

      socket.onclose = (ev) => {
        this.isConnecting = false;
        if (this.pingTimer) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        if (this.ws === socket) {
          this.ws = null;
        }
        // Si no fue un cierre explícito por no autorizado ni logout, reconectar con backoff
        if (ev.code !== 4001 && getStoredSessionToken()) {
          this.scheduleReconnect();
        }
      };
    } catch {
      this.isConnecting = false;
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const delay = Math.min(1000 * Math.pow(1.6, this.reconnectAttempt), 10000);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.ensureConnected();
    }, delay);
  }

  public disconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close(1000, 'Logout');
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.isConnecting = false;
    this.hasConnectedOnce = false;
  }
}

export const realtimeConnection = new RealtimeConnectionManager();

// Suscripción directa a eventos crudos por colección (para sincronizar dominios bajo demanda en vivo)
export function subscribeToCollectionBroadcast(
  collections: readonly string[],
  onChange: (collectionName: string) => void
): () => void {
  const watched = new Set(collections);
  return realtimeConnection.subscribeEvents((event) => {
    if (event.type === 'batch') {
      const touched = new Set<string>();
      for (const sub of event.events) {
        if (watched.has(sub.collection)) {
          touched.add(sub.collection);
        }
      }
      touched.forEach((col) => onChange(col));
      return;
    }
    if (watched.has(event.collection)) {
      onChange(event.collection);
    }
  });
}

// ============================================================================
// Constructores de Referencias y Consultas (API Compatible)
// ============================================================================
function generateDocId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function collection(_db: unknown, collectionName: string): CollectionRef {
  return { _kind: 'collection', collection: collectionName };
}

export function doc(dbOrCol: unknown, collectionOrId?: string, maybeId?: string): DocRef {
  if (
    dbOrCol &&
    typeof dbOrCol === 'object' &&
    '_kind' in dbOrCol &&
    (dbOrCol as CollectionRef)._kind === 'collection'
  ) {
    const colRef = dbOrCol as CollectionRef;
    return {
      _kind: 'doc',
      collection: colRef.collection,
      id: collectionOrId || generateDocId(),
    };
  }
  return {
    _kind: 'doc',
    collection: String(collectionOrId || ''),
    id: maybeId || generateDocId(),
  };
}

export function where(field: string, op: QueryFilter['op'], value: unknown): QueryConstraint {
  return { _constraint: 'where', field, op, value };
}

export function orderBy(field: string, direction: 'asc' | 'desc' = 'asc'): QueryConstraint {
  return { _constraint: 'orderBy', field, direction };
}

export function limit(count: number): QueryConstraint {
  return { _constraint: 'limit', count };
}

export function query(
  target: CollectionRef | QueryRef,
  ...constraints: QueryConstraint[]
): QueryRef {
  const filters: QueryFilter[] = target._kind === 'query' ? [...target.filters] : [];
  const orderBys: QueryOrderBy[] = target._kind === 'query' ? [...target.orderBys] : [];
  let maxLimit: number | undefined = target._kind === 'query' ? target.limit : undefined;

  for (const c of constraints) {
    if (c._constraint === 'where') {
      filters.push({ field: c.field, op: c.op, value: c.value });
    } else if (c._constraint === 'orderBy') {
      orderBys.push({ field: c.field, direction: c.direction });
    } else if (c._constraint === 'limit') {
      maxLimit = c.count;
    }
  }

  return {
    _kind: 'query',
    collection: target.collection,
    filters,
    orderBys,
    limit: maxLimit,
  };
}

export function serverTimestamp() {
  return { __colmenaServerTimestamp: true };
}

// ============================================================================
// Snapshots Helpers
// ============================================================================
function buildDocSnapshot<T = Record<string, unknown>>(
  id: string,
  docData: StoredDocument | null
): DocSnapshot<T> {
  return {
    id,
    exists: () => Boolean(docData),
    data: () => (docData ? (docData as unknown as T) : undefined),
    metadata: { fromCache: false, hasPendingWrites: false },
  };
}

function buildQuerySnapshot<T = Record<string, unknown>>(
  rawDocs: StoredDocument[]
): QuerySnapshot<T> {
  const docs: QueryDocSnapshot<T>[] = rawDocs.map((d) => ({
    id: d.id,
    exists: () => true,
    data: () => d as unknown as T,
  }));
  return {
    docs,
    empty: docs.length === 0,
    size: docs.length,
    forEach: (cb) => docs.forEach(cb),
    metadata: { fromCache: false, hasPendingWrites: false },
  };
}

// ============================================================================
// Operaciones CRUD + Tiempo Real sobre PostgreSQL + WebSockets
// ============================================================================
export async function getDoc<T = Record<string, any>>(ref: DocRef): Promise<DocSnapshot<T>> {
  const res = await apiFetch<{ exists: boolean; doc: StoredDocument | null }>(
    `/api/db/doc/${encodeURIComponent(ref.collection)}/${encodeURIComponent(ref.id)}`
  );
  return buildDocSnapshot<T>(ref.id, res.exists ? res.doc : null);
}

export const getDocFromServer = getDoc;

export async function getDocs<T = Record<string, any>>(
  ref: CollectionRef | QueryRef
): Promise<QuerySnapshot<T>> {
  const payload =
    ref._kind === 'query'
      ? {
          collection: ref.collection,
          filters: ref.filters,
          orderBys: ref.orderBys,
          limit: ref.limit,
        }
      : {
          collection: ref.collection,
          filters: [],
          orderBys: [],
        };

  const res = await apiFetch<{ docs: StoredDocument[] }>('/api/db/query', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return buildQuerySnapshot<T>(res.docs || []);
}

export const getDocsFromServer = getDocs;

export async function setDoc(
  ref: DocRef,
  data: object,
  options?: { merge?: boolean }
): Promise<void> {
  const cleanData = sanitizePayload(data) as Record<string, unknown>;
  const res = await apiFetch<{ doc: StoredDocument }>(
    `/api/db/doc/${encodeURIComponent(ref.collection)}/${encodeURIComponent(ref.id)}`,
    {
      method: 'PUT',
      body: JSON.stringify({ data: cleanData, merge: Boolean(options?.merge) }),
    }
  );
  if (res.doc) {
    realtimeConnection.emitLocalEvent({
      type: 'upsert',
      collection: ref.collection,
      id: res.doc.id,
      doc: res.doc,
    });
  }
}

export async function updateDoc(ref: DocRef, data: object): Promise<void> {
  await setDoc(ref, data, { merge: true });
}

export async function addDoc(
  ref: CollectionRef,
  data: object
): Promise<DocRef> {
  const newRef = doc(ref);
  await setDoc(newRef, { ...(data as Record<string, unknown>), id: newRef.id }, { merge: false });
  return newRef;
}

export async function deleteDoc(ref: DocRef): Promise<void> {
  await apiFetch<{ deleted: boolean }>(
    `/api/db/doc/${encodeURIComponent(ref.collection)}/${encodeURIComponent(ref.id)}`,
    {
      method: 'DELETE',
    }
  );
  realtimeConnection.emitLocalEvent({
    type: 'delete',
    collection: ref.collection,
    id: ref.id,
  });
}

export function writeBatch(_db?: unknown) {
  const operations: Array<{
    type: 'set' | 'update' | 'delete';
    collection: string;
    id: string;
    data?: Record<string, unknown>;
    merge?: boolean;
  }> = [];

  return {
    set(ref: DocRef, data: object, options?: { merge?: boolean }) {
      operations.push({
        type: 'set',
        collection: ref.collection,
        id: ref.id,
        data: sanitizePayload(data) as Record<string, unknown>,
        merge: Boolean(options?.merge),
      });
    },
    update(ref: DocRef, data: object) {
      operations.push({
        type: 'update',
        collection: ref.collection,
        id: ref.id,
        data: sanitizePayload(data) as Record<string, unknown>,
        merge: true,
      });
    },
    delete(ref: DocRef) {
      operations.push({
        type: 'delete',
        collection: ref.collection,
        id: ref.id,
      });
    },
    async commit() {
      if (operations.length === 0) return;
      await apiFetch<{ count: number }>('/api/db/batch', {
        method: 'POST',
        body: JSON.stringify({ operations }),
      });
      // Emitir refresco local en caso de que el WebSocket aún esté reconectando
      const touchedCols = Array.from(new Set(operations.map((op) => op.collection)));
      touchedCols.forEach((col) => {
        realtimeConnection.emitLocalEvent({ type: 'refresh', collection: col });
      });
    },
  };
}

// ============================================================================
// onSnapshot en Tiempo Real (PostgreSQL inicial + Push Instantáneo WebSocket)
// ============================================================================
export function onSnapshot<T = Record<string, any>>(
  ref: DocRef,
  onNext: (snap: DocSnapshot<T>) => void,
  onError?: (err: unknown) => void
): () => void;
export function onSnapshot<T = Record<string, any>>(
  ref: CollectionRef | QueryRef,
  onNext: (snap: QuerySnapshot<T>) => void,
  onError?: (err: unknown) => void
): () => void;
export function onSnapshot<T = Record<string, any>>(
  ref: DocRef | CollectionRef | QueryRef,
  onNext: ((snap: DocSnapshot<T>) => void) | ((snap: QuerySnapshot<T>) => void),
  onError?: (err: unknown) => void
): () => void {
  let active = true;

  if (ref._kind === 'doc') {
    const docCallback = onNext as (snap: DocSnapshot<T>) => void;

    const loadDoc = async () => {
      try {
        const snap = await getDoc<T>(ref);
        if (active) docCallback(snap);
      } catch (err) {
        if (active && onError) onError(err);
      }
    };

    void loadDoc();

    const unsubEvents = realtimeConnection.subscribeEvents((event) => {
      if (!active) return;
      const handleSingle = (
        ev:
          | { type: 'upsert'; collection: string; id: string; doc: StoredDocument }
          | { type: 'delete'; collection: string; id: string }
          | { type: 'refresh'; collection: string }
      ) => {
        if (ev.collection !== ref.collection) return;
        if (ev.type === 'refresh') {
          void loadDoc();
        } else if (ev.id === ref.id) {
          if (ev.type === 'delete') {
            docCallback(buildDocSnapshot<T>(ref.id, null));
          } else {
            docCallback(buildDocSnapshot<T>(ref.id, ev.doc));
          }
        }
      };

      if (event.type === 'batch') {
        event.events.forEach(handleSingle);
      } else {
        handleSingle(event);
      }
    });

    const unsubReconnect = realtimeConnection.subscribeReconnect(() => {
      if (active) void loadDoc();
    });

    return () => {
      active = false;
      unsubEvents();
      unsubReconnect();
    };
  }

  // Collection or Query subscription
  const queryCallback = onNext as (snap: QuerySnapshot<T>) => void;
  const filters = ref._kind === 'query' ? ref.filters : [];
  const orderBys = ref._kind === 'query' ? ref.orderBys : [];
  const maxLimit = ref._kind === 'query' ? ref.limit : undefined;
  let currentDocs: StoredDocument[] = [];
  let loadedInitial = false;

  const loadCollection = async () => {
    try {
      const snap = await getDocs<T>(ref);
      if (!active) return;
      currentDocs = snap.docs.map((d) => d.data() as unknown as StoredDocument);
      loadedInitial = true;
      queryCallback(snap);
    } catch (err) {
      if (active && onError) onError(err);
    }
  };

  void loadCollection();

  const unsubEvents = realtimeConnection.subscribeEvents((event) => {
    if (!active) return;
    if (!loadedInitial) {
      void loadCollection();
      return;
    }
    const reduced = applyRealtimeCollectionEvent(
      currentDocs,
      ref.collection,
      event,
      filters,
      orderBys,
      maxLimit
    );
    if (reduced.needsRefetch) {
      void loadCollection();
      return;
    }
    if (reduced.changed) {
      currentDocs = reduced.docs;
      queryCallback(buildQuerySnapshot<T>(currentDocs));
    }
  });

  const unsubReconnect = realtimeConnection.subscribeReconnect(() => {
    if (active) void loadCollection();
  });

  return () => {
    active = false;
    unsubEvents();
    unsubReconnect();
  };
}
