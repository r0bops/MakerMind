import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { validatePriceMark } from '../price-mark.mjs';
import { replayDecision } from '../replay.mjs';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/saucerswap-replay.json', import.meta.url), 'utf8'));
const [shock, quiet] = fixture.scenarios;

test('the weekend fixture removes 60 percent in integer liquidity units and keeps collected inventory', () => {
  const result = replayDecision(fixture, shock);
  assert.equal(result.mode, 'replay');
  assert.equal(result.decision, 'reduce-60');
  assert.deepEqual(result.startingInventory, { usdc: 4_999_999n, stock: 4_999_999n });
  assert.deepEqual(result.ticks, [-600, 600]);
  assert.deepEqual(result.alternatives.filter(({ veto }) => !veto).map(({ terminalValue }) => terminalValue),
    [10_177_264n, 10_487_082n, 10_808_902n]);
  assert.equal(result.alternatives.find(({ id }) => id === 'reduce-90').veto, 'MANDATE_SIZE_LIMIT');
  const selected = result.alternatives.find(({ id }) => id === result.decision);
  assert.equal(selected.removedLiquidity, 101_512_499n);
  assert.equal(selected.remainingLiquidity, 67_675_000n);
  assert.deepEqual(selected.collected, { usdc: 2_999_999n, stock: 2_999_999n });
  assert.equal(selected.versusHold, -441_095n);
  assert.equal(selected.gas, 12_000n);
  assert.deepEqual(selected.fees, { usdc: 8_000n, stock: 1_600n });
});

test('holding the underlying wins in a quiet market and the agent makes no transaction', () => {
  const result = replayDecision(fixture, quiet);
  assert.equal(result.decision, 'keep-position');
  assert.equal(result.benchmark.terminalValue, 10_009_997n);
  assert.ok(result.alternatives.every(({ terminalValue }) => terminalValue < result.benchmark.terminalValue));
  assert.equal(result.alternatives[0].gas, 0n);
});

test('marks accept the exact age and divergence limits and reject values beyond them', () => {
  const verify = (price, age) => validatePriceMark({
    mark: { ...shock.mark, observedAt: shock.decisionAt - age, priceBaseUnits: price },
    reference: shock.reference, decisionAt: shock.decisionAt, policy: fixture.pricePolicy,
  });
  assert.equal(verify('1005000', 30).valid, true);
  assert.equal(verify('1010000', 60).valid, true);
  assert.equal(verify('1010001', 60).reason, 'MARK_DIVERGENCE');
  assert.equal(verify('1020000', 30).reason, 'MARK_DIVERGENCE');
  assert.equal(verify('1000000', 61).reason, 'MARK_AGE');
  assert.equal(verify('1000000', -1).reason, 'MARK_AGE');
  assert.equal(verify(1_005_000, 30).reason, 'INVALID_PRICE_UNITS');
});

test('missing or self-referencing marks block all delegated moves and retain no-action', () => {
  for (const reference of [undefined, { ...shock.reference, source: shock.mark.source }]) {
    const result = replayDecision(fixture, { ...shock, reference });
    assert.equal(result.decision, 'keep-position');
    assert.equal(result.verdict.reason, 'MISSING_REFERENCE');
    assert.ok(result.alternatives.filter(({ removedLiquidity }) => removedLiquidity > 0n)
      .every(({ veto }) => veto === 'MISSING_REFERENCE'));
  }
});

test('stale marks and the mandate independently prevent the best-scoring withdrawal', () => {
  const stale = replayDecision(fixture, {
    ...shock, mark: { ...shock.mark, observedAt: shock.decisionAt - 61 },
  });
  assert.equal(stale.decision, 'keep-position');
  assert.equal(stale.verdict.reason, 'MARK_AGE');

  const capped = replayDecision({ ...fixture, mandate: { maxReductionBps: 3000 } }, shock);
  assert.equal(capped.decision, 'reduce-30');
  assert.equal(capped.alternatives.find(({ id }) => id === 'reduce-60').veto, 'MANDATE_SIZE_LIMIT');
});
