import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildWindowOffer, liveWindowProduct, windowRiskEffect } from '../live-window-signal.mjs';
import { decisionAt, evidenceSnapshot, snapshotFixture } from './support/snapshot-evidence.mjs';

const snapshot = evidenceSnapshot({ quote: { block: snapshotFixture.decisionBlock } });
const sample = (id, offset, price = '1.00000000') => ({ id, price, observedAt: decisionAt + offset });
const trades = [sample(1, -130), sample(2, -20), sample(3, 0)];

test('the offered window binds the size quote, sampled trades, decision and provider timestamps', () => {
  const offer = buildWindowOffer(snapshot, trades, decisionAt);
  assert.deepEqual(offer.signal.trades.map(t => t.id), [2, 3]);
  assert.equal(offer.signal.expiresAt, snapshot.expiresAt);
  const product = liveWindowProduct(JSON.parse(JSON.stringify(offer)));
  product.requireCurrent(decisionAt);
  assert.throws(() => product.requireCurrent(offer.signal.expiresAt), /purchase window/);
  assert.throws(() => product.requireCurrent(decisionAt - 1), /purchase window/);
  assert.equal(windowRiskEffect(offer.signal, decisionAt).withSignal, 'WITHIN_BAND');
  assert.equal(windowRiskEffect(offer.signal, offer.signal.expiresAt).withSignal, 'EXPIRED');
  const volatile = buildWindowOffer(snapshot, [...trades, sample(4, 0, '1.10000')], decisionAt);
  const effect = windowRiskEffect(volatile.signal, decisionAt);
  assert.equal(effect.withSignal, 'DIVERGENT');
  assert.equal(effect.worstTradeId, 4);
  assert.equal(effect.executionEligible, false);
  assert.notDeepEqual([...product.resources.values()][0], [...product.resources.values()][1]);
  assert.throws(() => liveWindowProduct({ ...offer, signal: { ...offer.signal, limitBps: 400 } }), /differs/);
  assert.throws(() => liveWindowProduct({ ...offer, snapshot: { ...snapshot, decisionId: 'desk:' + 'a'.repeat(64) } }), /differs/);
});

test('unavailable, duplicate, future or expired observations cannot be offered', () => {
  for (const rows of [[], [sample(1, -200), sample(2, -121)], [sample(1, -1), sample(1, 0)],
    [sample(1, -1), sample(2, 1)]]) assert.throws(() => buildWindowOffer(snapshot, rows, decisionAt));
  assert.throws(() => buildWindowOffer(snapshot, trades, snapshot.expiresAt), /expired/);
  assert.throws(() => buildWindowOffer({ ...snapshot, quote: { ...snapshot.quote, amountOut: '1' } }, trades, decisionAt), /digest/);
});
