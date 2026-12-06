import assert from 'node:assert/strict';
import test from 'node:test';
import { historicalBacktest } from '../historical-backtest.mjs';
import { MINUTE } from '../recorded-market.mjs';

const start = Date.parse('2023-03-10T00:00:00Z');
const at = new Date(start + MINUTE).toISOString();
const market = {
  feePoolSource: 'Test pool', feeRate: 0.001, position: { capital: 100, lower: 0.99, upper: 1.01, feeShare: 0.005 },
  feePool: [
    { at: start + MINUTE, open: 1, high: 1, low: 1, close: 1, volume: 100_000 },
    { at: start + 2 * MINUTE, open: 0.999, high: 1, low: 0.97, close: 0.97, volume: 2_000_000 },
    { at: start + 3 * MINUTE, open: 0.97, high: 1, low: 0.97, close: 1, volume: 100_000 },
  ],
  reference: [{ at: start + MINUTE, close: 1 }, { at: start + 2 * MINUTE, close: 0.97 }, { at: start + 3 * MINUTE, close: 1 }],
};
const plan = {
  at, analyst: { id: 'withdraw', reason: 'Reduce exposure', terms: { type: 'REDUCE', reduceBps: 10_000 } },
  risk: { proposal: 'withdraw', verdict: 'APPROVE', reason: 'Withdrawal allowed' },
};
const recording = { event: 'test-market', responseSource: 'Test fixture', actions: [plan],
  settings: { ruleRangeBps: 100, swapCostBps: 10, networkCost: 0.01 } };

test('backtest uses the next candle open, charges costs, and reproduces four portfolios', () => {
  const run = historicalBacktest(market, recording, true);
  assert.deepEqual(run, historicalBacktest(market, recording, true));
  assert.equal(run.minutes, 3);
  for (const [strategy, stats] of Object.entries(run.strategies)) {
    const marks = [run.initialCapital, ...run.series.map(row => row[strategy])];
    const drawdowns = marks.map((value, index) => {
      const peak = Math.max(...marks.slice(0, index + 1));
      return 100 * ((peak - value) / peak);
    });
    assert.equal(stats.maxDrawdownPct, Math.max(...drawdowns));
  }
  assert.equal(run.events[0].status, 'PENDING');
  assert.equal(run.events[1].price, 0.999);
  assert.equal(run.strategies.makerMind.feeIncome, 0.5);
  assert.equal(run.strategies.makerMind.networkCost, 0.01);
  assert.equal(run.strategies.static.feeIncome, 0.5);
  assert.equal(run.strategies.hold.feeIncome, 0);
  assert.equal(run.strategies.rule.networkCost, 0.01);
  assert.ok(run.strategies.makerMind.worst.value > run.strategies.static.worst.value);
});

test('an unapproved or differently authorized proposal produces no fill', () => {
  const veto = { ...plan, risk: { ...plan.risk, verdict: 'VETO' } };
  const run = historicalBacktest(market, { ...recording, actions: [veto] });
  assert.deepEqual(run.strategies.makerMind, run.strategies.static);
  assert.equal(run.events.length, 1);
  assert.equal(run.events[0].status, 'VETOED');
  const unrelated = { ...plan, risk: { ...plan.risk, proposal: 'different-action' } };
  assert.throws(() => historicalBacktest(market, { ...recording, actions: [unrelated] }), /Invalid recorded decision/);
});

test('the model checkpoint cannot see the following candle or its fill', () => {
  const run = historicalBacktest(market, recording, true, start + MINUTE);
  assert.equal(run.series.length, 1);
  assert.equal(run.checkpoint.reference.close, 1);
  assert.equal(run.checkpoint.poolPrice, 1);
  assert.ok(run.checkpoint.account.position);
  assert.equal(run.checkpoint.account.networkCost, 0);
  assert.equal(run.events.some(({ status }) => status === 'FILLED'), false);
  assert.throws(() => historicalBacktest(market, recording, false, start + 4 * MINUTE), /outside the replay window/);
});
