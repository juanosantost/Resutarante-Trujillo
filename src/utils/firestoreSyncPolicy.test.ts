import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REALTIME_OPERATIONAL_COLLECTIONS,
  STARTUP_REFERENCE_DOMAINS,
  getRequiredDomainsForView,
  selectDomainsToFetch,
  mergeRealtimeAndHistoricalOrders,
  mergeRealtimeAndHistoricalComandas,
  computeNextOrderNumber,
} from './firestoreSyncPolicy';
import type { Comanda, Order } from '../types';

test('operational views (home, mesas, cocina) trigger zero historical/back-office domain fetches', () => {
  assert.deepEqual(getRequiredDomainsForView('home'), []);
  assert.deepEqual(getRequiredDomainsForView('mesas'), []);
  assert.deepEqual(getRequiredDomainsForView('cocina'), []);
});

test('realtime operational collection list excludes unbounded historical collections', () => {
  const joined = REALTIME_OPERATIONAL_COLLECTIONS.join('|');
  assert.ok(joined.includes('orders(status=abierto)'));
  assert.ok(joined.includes('comandas(status=nueva|en_preparacion|lista)'));
  assert.ok(joined.includes('tables'));
  assert.ok(joined.includes('cashShifts(status=abierto)'));
  for (const forbidden of ['payments', 'auditLogs', 'inventoryMovements', 'cashClosures', 'expenses', 'purchases']) {
    assert.ok(!joined.includes(forbidden), `Historical collection ${forbidden} must not be real-time`);
  }
});

test('startup reference domains stay limited to lightweight lookup collections', () => {
  assert.ok(STARTUP_REFERENCE_DOMAINS.includes('paymentMethods'));
  assert.ok(STARTUP_REFERENCE_DOMAINS.includes('catalogConfig'));
  assert.ok(!STARTUP_REFERENCE_DOMAINS.includes('ordersHistory'));
  assert.ok(!STARTUP_REFERENCE_DOMAINS.includes('payments'));
  assert.ok(!STARTUP_REFERENCE_DOMAINS.includes('auditLogs'));
  assert.ok(!STARTUP_REFERENCE_DOMAINS.includes('inventoryMovements'));
});

test('caja, pedidos, inventario, auditoria, and reportes request their exact required domains', () => {
  const caja = getRequiredDomainsForView('caja');
  assert.ok(caja.includes('payments'));
  assert.ok(caja.includes('cashClosures'));
  assert.ok(caja.includes('cashMovements'));
  assert.ok(caja.includes('expenses'));
  assert.ok(caja.includes('otherIncomes'));
  assert.ok(caja.includes('abonos'));
  assert.ok(caja.includes('ordersHistory'));

  const pedidos = getRequiredDomainsForView('pedidos');
  assert.deepEqual(pedidos, ['ordersHistory', 'payments']);

  const inventario = getRequiredDomainsForView('inventario');
  assert.deepEqual(inventario, ['inventoryItems', 'inventoryMovements', 'productionLogs']);

  const auditoria = getRequiredDomainsForView('auditoria');
  assert.deepEqual(auditoria, ['auditLogs']);

  const reportes = getRequiredDomainsForView('reportes');
  assert.ok(reportes.includes('ordersHistory'));
  assert.ok(reportes.includes('comandasHistory'));
  assert.ok(reportes.includes('payments'));
  assert.ok(reportes.includes('purchases'));
});

test('selectDomainsToFetch respects TTL caching and force invalidation', () => {
  const now = 1_000_000;
  const lastLoaded = {
    payments: now - 2_000, // 2s ago (< 5s transactional TTL)
    ordersHistory: now - 10_000, // 10s ago (>= 5s transactional TTL)
    paymentMethods: now - 60_000, // 60s ago (< 5m reference TTL)
  };

  const toFetch = selectDomainsToFetch(
    ['payments', 'ordersHistory', 'paymentMethods', 'cashClosures'],
    lastLoaded,
    now
  );
  assert.deepEqual(toFetch, ['ordersHistory', 'cashClosures']);

  const forced = selectDomainsToFetch(
    ['payments', 'paymentMethods'],
    lastLoaded,
    now,
    { force: true }
  );
  assert.deepEqual(forced, ['payments', 'paymentMethods']);
});

test('mergeRealtimeAndHistoricalOrders deduplicates, prioritizes realtime active state, and sorts newest first', () => {
  const historical = [
    { id: 'ord-1', orderNumber: 101, status: 'facturado', total: 20000, createdAt: '2026-01-01T10:00:00.000Z' },
    { id: 'ord-2', orderNumber: 102, status: 'abierto', total: 15000, createdAt: '2026-01-01T12:00:00.000Z' },
  ] as Order[];

  const realtime = [
    // Live version of ord-2 has updated total
    { id: 'ord-2', orderNumber: 102, status: 'abierto', total: 27000, createdAt: '2026-01-01T12:00:00.000Z' },
    { id: 'ord-3', orderNumber: 103, status: 'abierto', total: 18000, createdAt: '2026-01-01T13:00:00.000Z' },
  ] as Order[];

  const merged = mergeRealtimeAndHistoricalOrders(realtime, historical);
  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.map((o) => o.id),
    ['ord-3', 'ord-2', 'ord-1']
  );
  assert.equal(merged.find((o) => o.id === 'ord-2')?.total, 27000);
});

test('mergeRealtimeAndHistoricalComandas prioritizes live kitchen status over stale history', () => {
  const historical = [
    { id: 'com-1', status: 'servida', createdAt: '2026-01-01T09:00:00.000Z' },
    { id: 'com-2', status: 'nueva', createdAt: '2026-01-01T11:00:00.000Z' },
  ] as Comanda[];

  const realtime = [
    { id: 'com-2', status: 'en_preparacion', createdAt: '2026-01-01T11:00:00.000Z' },
  ] as Comanda[];

  const merged = mergeRealtimeAndHistoricalComandas(realtime, historical);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'com-2');
  assert.equal(merged[0].status, 'en_preparacion');
  assert.equal(merged[1].id, 'com-1');
});

test('computeNextOrderNumber never resets to 101 when active open orders are empty', () => {
  // No open orders right now, but persisted counter is 245
  assert.equal(computeNextOrderNumber([], 245), 246);
  // Active order exists higher than persisted counter
  assert.equal(computeNextOrderNumber([{ orderNumber: 250 }], 245), 251);
  // Brand new branch with no orders and no counter
  assert.equal(computeNextOrderNumber([], null), 101);
});
