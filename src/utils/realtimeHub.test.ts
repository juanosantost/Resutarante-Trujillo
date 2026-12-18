import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isAllowedCollection,
  matchesQueryFilters,
  sortDocuments,
  applyRealtimeCollectionEvent,
  mergeDocumentData,
  sanitizePayload,
} from './realtimeHub.ts';

describe('realtimeHub pure utilities', () => {
  it('validates allowed collections and rejects unknown/malicious names', () => {
    assert.equal(isAllowedCollection('orders'), true);
    assert.equal(isAllowedCollection('cashClosures'), true);
    assert.equal(isAllowedCollection('users'), true);
    assert.equal(isAllowedCollection('branches'), true);
    assert.equal(isAllowedCollection('users; DROP TABLE users;--'), false);
    assert.equal(isAllowedCollection('nonexistent_collection'), false);
  });

  it('matches ==, !=, in, and numeric comparison filters accurately', () => {
    const doc = {
      id: 'ord-1',
      branchId: 'sede-buga',
      status: 'abierto',
      orderNumber: 42,
      nested: { kind: 'domicilio' },
    };

    assert.equal(
      matchesQueryFilters(doc, [
        { field: 'branchId', op: '==', value: 'sede-buga' },
        { field: 'status', op: 'in', value: ['abierto', 'pendiente'] },
        { field: 'orderNumber', op: '>=', value: 40 },
        { field: 'nested.kind', op: '==', value: 'domicilio' },
      ]),
      true
    );

    assert.equal(
      matchesQueryFilters(doc, [{ field: 'status', op: '==', value: 'cerrado' }]),
      false
    );

    assert.equal(
      matchesQueryFilters(doc, [{ field: 'status', op: '!=', value: 'abierto' }]),
      false
    );
  });

  it('applies upsert, update, filter-eviction, delete, and batch events idempotently', () => {
    const filters = [
      { field: 'branchId', op: '==' as const, value: 'sede-buga' },
      { field: 'status', op: '==' as const, value: 'abierto' },
    ];

    // Insert matching order
    const r1 = applyRealtimeCollectionEvent(
      [],
      'orders',
      {
        type: 'upsert',
        collection: 'orders',
        id: 'ord-1',
        doc: { id: 'ord-1', branchId: 'sede-buga', status: 'abierto', total: 25000 },
      },
      filters
    );
    assert.equal(r1.changed, true);
    assert.equal(r1.docs.length, 1);

    // Update same order idempotently (no duplicate)
    const r2 = applyRealtimeCollectionEvent(
      r1.docs,
      'orders',
      {
        type: 'upsert',
        collection: 'orders',
        id: 'ord-1',
        doc: { id: 'ord-1', branchId: 'sede-buga', status: 'abierto', total: 35000 },
      },
      filters
    );
    assert.equal(r2.docs.length, 1);
    assert.equal(r2.docs[0].total, 35000);

    // When order closes, it should be evicted from active orders subscription
    const r3 = applyRealtimeCollectionEvent(
      r2.docs,
      'orders',
      {
        type: 'upsert',
        collection: 'orders',
        id: 'ord-1',
        doc: { id: 'ord-1', branchId: 'sede-buga', status: 'cerrado', total: 35000 },
      },
      filters
    );
    assert.equal(r3.changed, true);
    assert.equal(r3.docs.length, 0);

    // Batch event handling
    const r4 = applyRealtimeCollectionEvent(
      [],
      'orders',
      {
        type: 'batch',
        events: [
          {
            type: 'upsert',
            collection: 'orders',
            id: 'ord-10',
            doc: { id: 'ord-10', branchId: 'sede-buga', status: 'abierto', orderNumber: 10 },
          },
          {
            type: 'upsert',
            collection: 'orders',
            id: 'ord-11',
            doc: { id: 'ord-11', branchId: 'sede-buga', status: 'abierto', orderNumber: 11 },
          },
          {
            type: 'delete',
            collection: 'orders',
            id: 'ord-10',
          },
        ],
      },
      filters
    );
    assert.equal(r4.docs.length, 1);
    assert.equal(r4.docs[0].id, 'ord-11');
  });

  it('sorts documents ascending and descending', () => {
    const items = [
      { id: 'b', order: 2 },
      { id: 'a', order: 1 },
      { id: 'c', order: 3 },
    ];
    assert.deepEqual(
      sortDocuments(items, [{ field: 'order', direction: 'desc' }]).map((i) => i.id),
      ['c', 'b', 'a']
    );
  });

  it('merges documents cleanly including dot-notation paths and strips undefined', () => {
    const existing = {
      id: 'b1',
      name: 'Sede Restrepo',
      receiptConfig: { prefix: 'RES-', showTax: true },
    };
    const merged = mergeDocumentData(
      existing,
      {
        'receiptConfig.showTax': false,
        extra: undefined,
        ts: { __colmenaServerTimestamp: true },
      },
      true
    );
    assert.equal(merged.name, 'Sede Restrepo');
    assert.deepEqual(merged.receiptConfig, { prefix: 'RES-', showTax: false });
    assert.equal('extra' in merged, false);
    assert.equal(typeof merged.ts, 'string');

    const sanitized = sanitizePayload({ a: 1, b: undefined, c: [1, undefined, 2] }) as Record<string, unknown>;
    assert.deepEqual(sanitized, { a: 1, c: [1, 2] });
  });
});
