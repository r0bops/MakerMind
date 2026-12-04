import assert from 'node:assert/strict';
import test from 'node:test';
import { planRangeChange } from '../range-policy.mjs';

const base = { position: { lower: -420, upper: 420 }, spotTick: -209, spacing: 60,
  hourlySigma: 0.04955, mintOpen: true, anchorTick: -250, additionalFees: 0.3, totalCost: 0.1 };

test('the forecast widens then narrows a range, and fee estimates gate a recenter', () => {
  const wider = planRangeChange(base);
  assert.equal(wider.action, 'WIDEN');
  assert.deepEqual(wider.target, { lower: -1020, upper: 1020 });
  const calm = { ...base, hourlySigma: 0.0004567, position: wider.target };
  const narrower = planRangeChange(calm);
  assert.equal(narrower.action, 'NARROW');
  assert.deepEqual(narrower.target, { lower: -300, upper: 300 });
  const nearEdge = { ...calm, position: narrower.target };
  assert.equal(planRangeChange({ ...nearEdge, additionalFees: 0.1 }).reason, 'COST_EXCEEDS_ADDITIONAL_FEES');
  assert.deepEqual(planRangeChange(nearEdge).target, { lower: -480, upper: 120 });
  assert.equal(planRangeChange(nearEdge).action, 'RECENTER');
});

test('a closed mint blocks proposed buys above the anchor', () => {
  const quote = planRangeChange({ ...base, mintOpen: false });
  assert.equal(quote.action, 'HOLD');
  assert.equal(quote.reason, 'BUY_LIQUIDITY_ABOVE_CLOSED_ANCHOR');
  assert.equal(planRangeChange({ ...base, mintOpen: false, anchorTick: base.spotTick }).action, 'WIDEN');
});

test('widening works for a position whose midpoint falls between usable ticks', () => {
  const result = planRangeChange({ ...base, position: { lower: -420, upper: 360 } });
  assert.equal(result.action, 'WIDEN');
  assert.deepEqual(result.target, { lower: -1020, upper: 1020 });
});
