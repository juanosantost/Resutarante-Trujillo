import type { AppView } from '../components/layout/AppLayout';
import type { Comanda, Order } from '../types';

/**
 * Colecciones que permanecen en tiempo real (onSnapshot) únicamente para la operación en vivo.
 * Ninguna colección histórica o de solo consulta pertenece a esta lista.
 */
export const REALTIME_OPERATIONAL_COLLECTIONS = [
  'orders(status=abierto)',
  'comandas(status=nueva|en_preparacion|lista)',
  'tables',
  'cashShifts(status=abierto)',
  'products',
  'modifierGroups',
  'system_settings/quick_sale_config',
] as const;

export const ACTIVE_COMANDA_STATUSES = ['nueva', 'en_preparacion', 'lista'] as const;

/**
 * Dominios de datos cargados bajo demanda (getDocs) para evitar listeners permanentes
 * sobre historiales o catálogos administrativos y proteger la cuota gratuita de Firestore.
 */
export type DataDomain =
  | 'catalogConfig' // categories, menuCategories, menuItems
  | 'paymentMethods' // payment_methods
  | 'salonConfig' // areas, prepStations
  | 'inventoryItems' // inventoryItems
  | 'separados' // separados
  | 'cartera' // cartera
  | 'customers' // customers
  | 'ordersHistory' // orders (histórico completo de la sucursal)
  | 'comandasHistory' // comandas (histórico completo de la sucursal)
  | 'payments' // payments
  | 'cashMovements' // cashMovements
  | 'cashClosures' // cashClosures
  | 'expenses' // expenses
  | 'otherIncomes' // other_incomes
  | 'abonos' // abonos
  | 'inventoryMovements' // inventoryMovements (Kardex)
  | 'productionLogs' // productionLogs
  | 'auditLogs' // auditLogs
  | 'suppliers' // suppliers
  | 'purchases' // purchases
  | 'supplierAdvances' // supplierAdvances
  | 'purchasePayments' // purchasePayments
  | 'supplierAdvanceReintegros' // supplierAdvanceReintegros
  | 'loyaltyTransactions'; // loyaltyTransactions

/**
 * Dominios livianos de referencia que se cargan una sola vez al iniciar sesión / cambiar de sucursal
 * mediante getDocs (sin listener permanente onSnapshot).
 */
export const STARTUP_REFERENCE_DOMAINS: readonly DataDomain[] = [
  'catalogConfig',
  'paymentMethods',
  'salonConfig',
  'inventoryItems',
  'separados',
  'cartera',
  'customers',
] as const;

/**
 * Dominios transaccionales/históricos que deben refrescarse al abrir su vista para reflejar
 * movimientos recientes hechos por otros dispositivos, sin mantener listeners permanentes.
 */
export const TRANSACTIONAL_REFRESH_ON_ENTER_DOMAINS: ReadonlySet<DataDomain> = new Set<DataDomain>([
  'ordersHistory',
  'comandasHistory',
  'payments',
  'cashMovements',
  'cashClosures',
  'expenses',
  'otherIncomes',
  'abonos',
  'inventoryMovements',
  'productionLogs',
  'auditLogs',
  'purchases',
  'supplierAdvances',
  'purchasePayments',
  'supplierAdvanceReintegros',
  'loyaltyTransactions',
  'separados',
  'cartera',
]);

const VIEW_DOMAIN_MAP: Record<AppView, readonly DataDomain[]> = {
  // Vistas operativas 100% alimentadas por listeners operativos + referencia inicial (0 lecturas históricas)
  home: [],
  mesas: [],
  cocina: [],
  manual: [],
  usuarios: [],
  sucursales: [],
  config: [],
  'config-botones': [],

  // Configuración y catálogo bajo demanda
  catalogo: ['catalogConfig'],
  'medios-pago': ['paymentMethods'],
  'config-mesas': ['salonConfig'],

  // Historial comercial y despachos
  pedidos: ['ordersHistory', 'payments'],
  domicilios: ['ordersHistory', 'payments', 'customers'],

  // Caja y Cuadre
  caja: [
    'ordersHistory',
    'payments',
    'cashMovements',
    'cashClosures',
    'expenses',
    'otherIncomes',
    'abonos',
    'purchasePayments',
    'supplierAdvances',
    'supplierAdvanceReintegros',
    'paymentMethods',
  ],

  // Ingresos y Otros Ingresos
  ingresos: [
    'ordersHistory',
    'payments',
    'otherIncomes',
    'abonos',
    'supplierAdvanceReintegros',
    'cashMovements',
    'paymentMethods',
    'customers',
    'separados',
    'cartera',
  ],
  'otros-ingresos': ['otherIncomes', 'paymentMethods'],

  // Desembolsos, Compras, Gastos y Proveedores
  desembolsos: [
    'expenses',
    'purchases',
    'purchasePayments',
    'supplierAdvances',
    'suppliers',
    'cashMovements',
    'paymentMethods',
  ],
  compras: [
    'expenses',
    'purchases',
    'purchasePayments',
    'supplierAdvances',
    'supplierAdvanceReintegros',
    'suppliers',
    'cashMovements',
    'paymentMethods',
  ],
  'registrar-gasto': ['expenses', 'suppliers', 'paymentMethods'],
  'registrar-compra': ['purchases', 'suppliers', 'supplierAdvances', 'inventoryItems', 'paymentMethods'],
  proveedores: [
    'suppliers',
    'purchases',
    'supplierAdvances',
    'purchasePayments',
    'supplierAdvanceReintegros',
  ],
  'cuentas-por-pagar': [
    'suppliers',
    'purchases',
    'supplierAdvances',
    'purchasePayments',
    'supplierAdvanceReintegros',
    'paymentMethods',
  ],
  'anticipos-proveedores': [
    'suppliers',
    'purchases',
    'supplierAdvances',
    'purchasePayments',
    'supplierAdvanceReintegros',
    'paymentMethods',
  ],

  // Inventario y Producción
  inventario: ['inventoryItems', 'inventoryMovements', 'productionLogs'],

  // Clientes, Separados y Cartera
  clientes: ['customers', 'loyaltyTransactions', 'ordersHistory', 'payments', 'cartera', 'separados'],
  separados: ['separados', 'abonos', 'customers', 'paymentMethods'],
  cartera: ['cartera', 'abonos', 'customers', 'ordersHistory', 'paymentMethods'],

  // Reportes y Auditoría
  reportes: [
    'ordersHistory',
    'comandasHistory',
    'payments',
    'cashMovements',
    'cashClosures',
    'expenses',
    'otherIncomes',
    'abonos',
    'purchases',
    'purchasePayments',
    'supplierAdvances',
    'supplierAdvanceReintegros',
    'inventoryItems',
    'inventoryMovements',
    'customers',
    'separados',
    'cartera',
  ],
  auditoria: ['auditLogs'],
};

/**
 * Devuelve los dominios bajo demanda que requiere una vista específica.
 */
export function getRequiredDomainsForView(view: AppView): DataDomain[] {
  return [...(VIEW_DOMAIN_MAP[view] || [])];
}

/**
 * Determina qué dominios de una vista deben consultarse en Firestore ahora,
 * evitando re-descargas innecesarias si ya se cargaron recientemente.
 */
export function selectDomainsToFetch(
  requestedDomains: readonly DataDomain[],
  lastLoadedAtByDomain: Partial<Record<DataDomain, number>>,
  nowMs: number,
  options?: {
    force?: boolean;
    transactionalTtlMs?: number;
    referenceTtlMs?: number;
  }
): DataDomain[] {
  const force = Boolean(options?.force);
  const transactionalTtlMs = options?.transactionalTtlMs ?? 5_000;
  const referenceTtlMs = options?.referenceTtlMs ?? 300_000;

  const unique = Array.from(new Set(requestedDomains));
  if (force) return unique;

  return unique.filter((domain) => {
    const lastLoadedAt = lastLoadedAtByDomain[domain];
    if (!lastLoadedAt) return true;
    const ttl = TRANSACTIONAL_REFRESH_ON_ENTER_DOMAINS.has(domain)
      ? transactionalTtlMs
      : referenceTtlMs;
    return nowMs - lastLoadedAt >= ttl;
  });
}

function getTimeMs(iso?: string): number {
  if (!iso) return 0;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : 0;
}

/**
 * Combina pedidos abiertos en tiempo real con el historial cargado bajo demanda.
 * - Si un pedido existe en tiempo real (abierto), esa versión SIEMPRE prevalece.
 * - Si un pedido estaba abierto en el historial en caché pero dejó de estar en tiempo real
 *   y ya fue reemplazado/actualizado localmente, mantiene el historial sin duplicados.
 * - Ordena siempre de más reciente a más antiguo.
 */
export function mergeRealtimeAndHistoricalOrders(
  realtimeActiveOrders: readonly Order[],
  historicalOrders: readonly Order[],
  locallyClosedOrderIds?: ReadonlySet<string>
): Order[] {
  const byId = new Map<string, Order>();

  for (const hist of historicalOrders) {
    if (!hist?.id) continue;
    // Si el historial aún muestra como 'abierto' un pedido que acabamos de cerrar/anular,
    // pero aún no refrescamos el historial completo, respetamos el estado cerrado si existe.
    byId.set(hist.id, hist);
  }

  for (const live of realtimeActiveOrders) {
    if (!live?.id) continue;
    if (locallyClosedOrderIds?.has(live.id) && live.status === 'abierto') {
      continue;
    }
    byId.set(live.id, live);
  }

  return Array.from(byId.values()).sort(
    (a, b) => getTimeMs(b.createdAt) - getTimeMs(a.createdAt)
  );
}

/**
 * Combina comandas activas en tiempo real con el historial de comandas (solo cargado en Reportes).
 * La versión en tiempo real siempre prevalece sobre la histórica para evitar estados desactualizados.
 */
export function mergeRealtimeAndHistoricalComandas(
  realtimeActiveComandas: readonly Comanda[],
  historicalComandas: readonly Comanda[]
): Comanda[] {
  const byId = new Map<string, Comanda>();

  for (const hist of historicalComandas) {
    if (!hist?.id) continue;
    byId.set(hist.id, hist);
  }

  for (const live of realtimeActiveComandas) {
    if (!live?.id) continue;
    byId.set(live.id, live);
  }

  return Array.from(byId.values()).sort(
    (a, b) => getTimeMs(b.createdAt) - getTimeMs(a.createdAt)
  );
}

/**
 * Calcula el siguiente consecutivo de pedido sin reiniciarse a 101 cuando no hay pedidos abiertos.
 */
export function computeNextOrderNumber(
  loadedOrders: readonly Pick<Order, 'orderNumber'>[],
  persistedLastOrderNumber?: number | null,
  fallbackBase: number = 100
): number {
  let maxNumber = fallbackBase;

  if (typeof persistedLastOrderNumber === 'number' && Number.isFinite(persistedLastOrderNumber)) {
    maxNumber = Math.max(maxNumber, Math.floor(persistedLastOrderNumber));
  }

  for (const o of loadedOrders) {
    if (typeof o?.orderNumber === 'number' && Number.isFinite(o.orderNumber)) {
      maxNumber = Math.max(maxNumber, Math.floor(o.orderNumber));
    }
  }

  return maxNumber + 1;
}
