import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isFirestoreQuotaError,
  normalizeFirestoreDocument,
  normalizeFirestoreValue,
  KNOWN_DEMO_SEED_IDS,
} from './firestoreImportUtils.ts';

describe('firestoreImportUtils', () => {
  it('converts Firestore Timestamp objects (method and plain) to ISO strings', () => {
    const withToDate = {
      toDate: () => new Date('2026-12-18T15:30:00.000Z'),
    };
    const plainTimestamp = { seconds: 1766071800, nanoseconds: 0 };

    const doc = normalizeFirestoreDocument('ord-1', {
      createdAt: withToDate,
      updatedAt: plainTimestamp,
      nested: { paidAt: withToDate, undef: undefined },
      items: [{ name: 'Almuerzo', price: 15000, ignored: undefined }],
    });

    assert.equal(doc.id, 'ord-1');
    assert.equal(doc.createdAt, '2026-12-18T15:30:00.000Z');
    assert.equal(typeof doc.updatedAt, 'string');
    assert.equal((doc.nested as Record<string, unknown>).paidAt, '2026-12-18T15:30:00.000Z');
    assert.equal('undef' in (doc.nested as Record<string, unknown>), false);
    assert.deepEqual(doc.items, [{ name: 'Almuerzo', price: 15000 }]);
  });

  it('detects Firestore quota errors reliably across error codes and messages', () => {
    assert.equal(
      isFirestoreQuotaError({ code: 'resource-exhausted', message: 'Quota exceeded' }),
      true
    );
    assert.equal(
      isFirestoreQuotaError(new Error('HTTP 429 RESOURCE_EXHAUSTED')),
      true
    );
    assert.equal(isFirestoreQuotaError(new Error('Permission denied')), false);
  });

  it('preserves primitives, nulls, and lists of known demo seed IDs', () => {
    assert.equal(normalizeFirestoreValue(null), null);
    assert.equal(normalizeFirestoreValue(42), 42);
    assert.ok(KNOWN_DEMO_SEED_IDS.customers.includes('cust-buga-01'));
    assert.ok(KNOWN_DEMO_SEED_IDS.separados.includes('sep-buga-101'));
  });
});
