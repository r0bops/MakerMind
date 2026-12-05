import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readKrakenTrade } from '../kraken-trade.mjs';
import { assertExecutableDeskReference } from '../desk-freshness.mjs';
import { evidenceSnapshot, decisionAt } from './support/snapshot-evidence.mjs';

test('a fresh Kraken fetch preserves the older trade timestamp for the snapshot gate', async () => {
  const result = await readKrakenTrade('USDCUSD', {
    now: () => decisionAt * 1000,
    fetchImpl: async () => Response.json({ error: [], result: {
      USDCUSD: [['0.99985000', '500', decisionAt - 120.5, 'b', 'l', '', 42]], last: 'unrelated-cursor',
    } }),
  });
  assert.equal(result.observedAt, decisionAt - 121);
  assert.equal(result.fetchedAt, decisionAt);
  assert.equal(result.priceBaseUnits, '99985000');
  assert.equal(result.snapshot, 'kraken:USDCUSD:trade:42');
  assert.equal(evidenceSnapshot({ reference: result }).reason, 'REFERENCE_AGE');
});

test('a timestamped benchmark can qualify for display while remaining read-only', () => {
  const snapshot = evidenceSnapshot();
  assert.equal(snapshot.status, 'READY');
  assert.throws(() => assertExecutableDeskReference(snapshot), /read-only/);
  assert.doesNotThrow(() => assertExecutableDeskReference({ reference: { kind: 'provider-feed' } }));
  assert.throws(() => assertExecutableDeskReference({ reference: {} }), /read-only/);
  assert.throws(() => assertExecutableDeskReference(null), /read-only/);
});

test('a missing provider timestamp or fetch-only observation cannot qualify', async () => {
  await assert.rejects(readKrakenTrade('USDCUSD', {
    fetchImpl: async () => Response.json({ error: [], result: { USDCUSD: [['0.99985000', '500']] } }),
  }), /no usable USDCUSD trade timestamp/);
  const snapshot = evidenceSnapshot({ reference: { observationKind: 'fetch-time', fetchedAt: decisionAt } });
  assert.equal(snapshot.status, 'HOLD');
  assert.equal(snapshot.reason, 'REFERENCE_MISMATCH');
});
