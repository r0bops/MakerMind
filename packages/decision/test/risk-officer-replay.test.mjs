import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareRiskPolicies } from '../risk-officer-replay.mjs';

const read = (file) => JSON.parse(readFileSync(new URL('../fixtures/' + file, import.meta.url), 'utf8'));
const development = read('usdc-depeg-kraken-2023-03.json').points;
const holdout = read('usdc-risk-holdout-kraken-2023-03.json').points;

test('the same officer veto misses the profitable shock hedge and saves costs in the held-out window', async () => {
  assert.ok(BigInt(holdout[0].tradeAtUnixNs) > BigInt(development.at(-1).tradeAtUnixNs));
  const [shock, quiet] = await Promise.all([
    compareRiskPolicies({ id: 'shock', opening: development.find(({ tradeId }) => tradeId === '6708660'),
      closing: development.find(({ tradeId }) => tradeId === '6736258') }),
    compareRiskPolicies({ id: 'holdout', opening: holdout[0], closing: holdout.at(-1) }),
  ]);
  for (const result of [shock, quiet]) {
    assert.equal(result.rules.action, 'SWAP');
    assert.equal(result.riskOfficer.action, 'HOLD');
    assert.ok(result.rules.estimatedMargin > 0n && result.riskOfficer.challengedMargin < 0n);
  }
  assert.deepEqual(shock.winners, ['fixed10Percent']);
  assert.ok(shock.values.rules > shock.values.riskOfficer);
  assert.deepEqual(quiet.winners, ['hold', 'riskOfficer']);
  assert.ok(quiet.values.riskOfficer > quiet.values.rules);
});
