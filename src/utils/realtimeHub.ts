export const ALLOWED_COLLECTIONS = [
  'users',
  'branches',
  'abonos',
  'areas',
  'auditLogs',
  'cartera',
  'cashClosures',
  'cashMovements',
  'cashShifts',
  'categories',
  'comandas',
  'customers',
  'deliveryDrivers',
  'expenses',
  'inventoryItems',
  'inventoryMovements',
  'loyaltyTransactions',
  'menuCategories',
  'menuItems',
  'modifierGroups',
  'orders',
  'other_incomes',
  'payment_methods',
  'payments',
  'prepStations',
  'productionLogs',
  'products',
  'purchasePayments',
  'purchases',
  'separados',
  'supplierAdvanceReintegros',
  'supplierAdvances',
  'suppliers',
  'system_settings',
  'tables',
] as const;

export type AllowedCollection = (typeof ALLOWED_COLLECTIONS)[number];

const ALLOWED_SET = new Set<string>(ALLOWED_COLLECTIONS);

export function isAllowedCollection(name: string): name is AllowedCollection {
  return ALLOWED_SET.has(name);
}

export type FilterOperator = '==' | '!=' | 'in' | '>' | '>=' | '<' | '<=';

export interface QueryFilter {
  field: string;
  op: FilterOperator;
  value: unknown;
}

export interface QueryOrderBy {
  field: string;
  direction: 'asc' | 'desc';
}

export interface StoredDocument {
  id: string;
  [key: string]: unknown;
}

export type RealtimeEvent =
  | {
      type: 'upsert';
      collection: string;
      id: string;
      doc: StoredDocument;
      timestamp?: number;
    }
  | {
      type: 'delete';
      collection: string;
      id: string;
      timestamp?: number;
    }
  | {
      type: 'refresh';
      collection: string;
      timestamp?: number;
    }
  | {
      type: 'batch';
      events: Array<
        | { type: 'upsert'; collection: string; id: string; doc: StoredDocument }
        | { type: 'delete'; collection: string; id: string }
        | { type: 'refresh'; collection: string }
      >;
      timestamp?: number;
    };

export function getFieldByPath(obj: Record<string, unknown>, path: string): unknown {
  if (!path.includes('.')) {
    return obj[path];
  }
  const parts = path.split('.');
  let current: unknown = obj;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

export function matchesQueryFilters(
  doc: Record<string, unknown>,
  filters: readonly QueryFilter[] = []
): boolean {
  for (const filter of filters) {
    const fieldValue = getFieldByPath(doc, filter.field);
    switch (filter.op) {
      case '==':
        if (fieldValue !== filter.value) return false;
        break;
      case '!=':
        if (fieldValue === filter.value) return false;
        break;
      case 'in':
        if (!Array.isArray(filter.value) || !filter.value.includes(fieldValue)) {
          return false;
        }
        break;
      case '>':
        if (fieldValue === undefined || fieldValue === null || !(String(fieldValue) > String(filter.value))) {
          if (typeof fieldValue === 'number' && typeof filter.value === 'number') {
            if (!(fieldValue > filter.value)) return false;
          } else {
            return false;
          }
        }
        break;
      case '>=':
        if (typeof fieldValue === 'number' && typeof filter.value === 'number') {
          if (!(fieldValue >= filter.value)) return false;
        } else if (fieldValue === undefined || fieldValue === null || !(String(fieldValue) >= String(filter.value))) {
          return false;
        }
        break;
      case '<':
        if (typeof fieldValue === 'number' && typeof filter.value === 'number') {
          if (!(fieldValue < filter.value)) return false;
        } else if (fieldValue === undefined || fieldValue === null || !(String(fieldValue) < String(filter.value))) {
          return false;
        }
        break;
      case '<=':
        if (typeof fieldValue === 'number' && typeof filter.value === 'number') {
          if (!(fieldValue <= filter.value)) return false;
        } else if (fieldValue === undefined || fieldValue === null || !(String(fieldValue) <= String(filter.value))) {
          return false;
        }
        break;
      default:
        return false;
    }
  }
  return true;
}

export function sortDocuments<T extends Record<string, unknown>>(
  docs: readonly T[],
  orderBys: readonly QueryOrderBy[] = []
): T[] {
  if (orderBys.length === 0) return [...docs];
  return [...docs].sort((a, b) => {
    for (const order of orderBys) {
      const av = getFieldByPath(a, order.field);
      const bv = getFieldByPath(b, order.field);
      if (av === bv) continue;
      if (av === undefined || av === null) return order.direction === 'asc' ? -1 : 1;
      if (bv === undefined || bv === null) return order.direction === 'asc' ? 1 : -1;
      let cmp = 0;
      if (typeof av === 'number' && typeof bv === 'number') {
        cmp = av - bv;
      } else {
        cmp = String(av).localeCompare(String(bv));
      }
      if (cmp !== 0) {
        return order.direction === 'asc' ? cmp : -cmp;
      }
    }
    return 0;
  });
}

/**
 * Aplica de forma idempotente un evento en tiempo real sobre una colección suscrita en memoria.
 */
export function applyRealtimeCollectionEvent(
  currentDocs: readonly StoredDocument[],
  collectionName: string,
  event: RealtimeEvent,
  filters: readonly QueryFilter[] = [],
  orderBys: readonly QueryOrderBy[] = [],
  maxLimit?: number
): { docs: StoredDocument[]; changed: boolean; needsRefetch: boolean } {
  if (event.type === 'batch') {
    let docs = [...currentDocs];
    let changed = false;
    let needsRefetch = false;
    for (const sub of event.events) {
      const res = applyRealtimeCollectionEvent(docs, collectionName, sub, filters, orderBys, maxLimit);
      docs = res.docs;
      if (res.changed) changed = true;
      if (res.needsRefetch) needsRefetch = true;
    }
    return { docs, changed, needsRefetch };
  }

  if (event.collection !== collectionName) {
    return { docs: [...currentDocs], changed: false, needsRefetch: false };
  }

  if (event.type === 'refresh') {
    return { docs: [...currentDocs], changed: false, needsRefetch: true };
  }

  if (event.type === 'delete') {
    const exists = currentDocs.some((d) => d.id === event.id);
    if (!exists) {
      return { docs: [...currentDocs], changed: false, needsRefetch: false };
    }
    return {
      docs: currentDocs.filter((d) => d.id !== event.id),
      changed: true,
      needsRefetch: false,
    };
  }

  // Upsert event
  const normalizedDoc: StoredDocument = { ...event.doc, id: event.id };
  const matches = matchesQueryFilters(normalizedDoc, filters);
  const existingIdx = currentDocs.findIndex((d) => d.id === event.id);

  if (!matches) {
    if (existingIdx === -1) {
      return { docs: [...currentDocs], changed: false, needsRefetch: false };
    }
    return {
      docs: currentDocs.filter((d) => d.id !== event.id),
      changed: true,
      needsRefetch: false,
    };
  }

  const next = [...currentDocs];
  if (existingIdx >= 0) {
    next[existingIdx] = normalizedDoc;
  } else {
    next.push(normalizedDoc);
  }

  const sorted = orderBys.length > 0 ? sortDocuments(next, orderBys) : next;
  const limited = typeof maxLimit === 'number' && maxLimit > 0 ? sorted.slice(0, maxLimit) : sorted;

  return {
    docs: limited,
    changed: true,
    needsRefetch: false,
  };
}

/**
 * Sanitiza un objeto recursivamente eliminando propiedades `undefined` y convierte valores
 * especiales tipo serverTimestamp() a ISO string.
 */
export function sanitizePayload(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => sanitizePayload(item));
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (obj.__colmenaServerTimestamp === true) {
      return new Date().toISOString();
    }
    const cleaned: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(obj)) {
      if (val !== undefined) {
        cleaned[key] = sanitizePayload(val);
      }
    }
    return cleaned;
  }
  return value;
}

/**
 * Fusiona un documento existente con un parche (soporta rutas con punto estilo Firestore updateDoc).
 */
export function mergeDocumentData(
  existing: Record<string, unknown> | null,
  patch: Record<string, unknown>,
  merge: boolean
): Record<string, unknown> {
  const cleanPatch = (sanitizePayload(patch) || {}) as Record<string, unknown>;
  if (!merge || !existing) {
    return { ...cleanPatch };
  }
  const result: Record<string, unknown> = { ...existing };
  for (const [key, value] of Object.entries(cleanPatch)) {
    if (key.includes('.')) {
      const parts = key.split('.');
      let target: Record<string, unknown> = result;
      for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        const nextVal = target[part];
        if (!nextVal || typeof nextVal !== 'object' || Array.isArray(nextVal)) {
          target[part] = {};
        } else {
          target[part] = { ...(nextVal as Record<string, unknown>) };
        }
        target = target[part] as Record<string, unknown>;
      }
      target[parts[parts.length - 1]] = value;
    } else {
      result[key] = value;
    }
  }
  return result;
}
