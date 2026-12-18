/**
 * Utilidades puras para normalizar documentos exportados/leídos desde Firestore
 * antes de insertarlos en Cloud SQL (PostgreSQL).
 */

export const KNOWN_DEMO_SEED_IDS: Record<string, readonly string[]> = {
  menuItems: [
    'prod-burger-colmena',
    'prod-lomo-trapo',
    'prod-ajiaco-colmena',
    'prod-picada-gourmet',
    'prod-limonada-coco',
    'prod-cerveza-mestiza',
    'prod-volcan-chocolate',
  ],
  inventoryItems: [
    'inv-carne-angus',
    'inv-lomo-fino',
    'inv-pechuga-pollo',
    'inv-costilla-cerdo',
    'inv-pan-brioche',
    'inv-queso-cheddar',
    'inv-miel-colmena',
    'inv-papa-criolla',
    'inv-leche-coco',
    'inv-cerveza-mestiza',
    'inv-chocolate-70',
  ],
  customers: ['cust-buga-01', 'cust-buga-02', 'cust-buga-03'],
  separados: ['sep-buga-101'],
  cartera: ['crd-buga-201'],
  abonos: ['abn-init-sep-101', 'abn-init-crd-201'],
  suppliers: ['sup-buga-01', 'sup-buga-02'],
  supplierAdvances: ['adv-buga-101'],
  purchases: ['pur-buga-501'],
  purchasePayments: ['pay-buga-701', 'pay-buga-702'],
};

/**
 * Detecta errores de cuota agotada de Firestore (HTTP 429 / resource-exhausted).
 */
export function isFirestoreQuotaError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '').toLowerCase()
      : '';
  return (
    code.includes('resource-exhausted') ||
    msg.includes('quota') ||
    msg.includes('resource-exhausted') ||
    msg.includes('resource_exhausted') ||
    msg.includes('429')
  );
}

/**
 * Convierte recursivamente valores nativos de Firestore (Timestamp, Date, GeoPoint, DocumentReference)
 * a tipos JSON limpios compatibles con PostgreSQL JSONB y el frontend.
 */
export function normalizeFirestoreValue(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (value === null) return null;

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => normalizeFirestoreValue(item));
  }

  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;

    // Firestore Timestamp con método toDate()
    if (typeof obj.toDate === 'function') {
      try {
        const d = (obj.toDate as () => Date)();
        if (d instanceof Date && !Number.isNaN(d.getTime())) {
          return d.toISOString();
        }
      } catch {
        // continuar con verificación de seconds
      }
    }

    // Firestore Timestamp plano { seconds, nanoseconds }
    if (
      typeof obj.seconds === 'number' &&
      typeof obj.nanoseconds === 'number' &&
      Object.keys(obj).every((k) => k === 'seconds' || k === 'nanoseconds' || k === 'type')
    ) {
      return new Date(obj.seconds * 1000 + Math.floor(obj.nanoseconds / 1_000_000)).toISOString();
    }

    // DocumentReference { id, path }
    if (typeof obj.path === 'string' && typeof obj.id === 'string' && 'firestore' in obj) {
      return obj.id;
    }

    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v !== undefined) {
        result[k] = normalizeFirestoreValue(v);
      }
    }
    return result;
  }

  return value;
}

export function normalizeFirestoreDocument(
  id: string,
  raw: Record<string, unknown>
): Record<string, unknown> {
  const normalized = (normalizeFirestoreValue(raw) || {}) as Record<string, unknown>;
  return {
    ...normalized,
    id,
  };
}
