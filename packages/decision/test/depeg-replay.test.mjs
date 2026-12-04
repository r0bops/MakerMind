import assert from 'node:assert/strict';
import { test } from 'node:test';
import { depegFixture, replayDepeg } from '../depeg-replay.mjs';

test('both recorded warnings reduce liquidity while the position is in range', () => {
  const { points, policy } = depegFixture();
  const replay = replayDepeg(points, policy);
  assert.deepEqual(replay.actions.map(({ tradeId, removed, remaining }) => [tradeId, removed, remaining]), [
    ['6708660', 510000000n, 1190000000n],
    ['6713875', 1190000000n, 0n],
  ]);
  assert.equal(replay.firstBelowRange.tradeId, '6715180');
  assert.ok(replay.actions.every(({ tradeAtUnixNs }) => BigInt(tradeAtUnixNs) < BigInt(replay.firstBelowRange.tradeAtUnixNs)));
});

test('the report includes after-cost comparisons at the first range break and at the end', () => {
  const { points, policy } = depegFixture();
  const { firstBelowRange, end } = replayDepeg(points, policy);
  assert.equal(firstBelowRange.cost, 24000n);
  assert.ok(firstBelowRange.hold > firstBelowRange.warningPolicy);
  assert.ok(firstBelowRange.warningPolicy > firstBelowRange.staticPosition);
  assert.ok(end.hold > end.staticPosition);
  assert.ok(end.staticPosition > end.warningPolicy);
});

test('a gap straight through the range does not manufacture an in-range exit', () => {
  const { points, policy } = depegFixture();
  const firstOutOfRange = points.find(({ tradeId }) => tradeId === '6715180');
  const replay = replayDepeg([points[0], firstOutOfRange], policy);
  assert.deepEqual(replay.actions, []);
  assert.equal(replay.end.warningPolicy, replay.end.staticPosition);
});
