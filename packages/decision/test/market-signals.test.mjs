import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { estimateVolatility, evaluateSignals } from '../market-signals.mjs';
import { DAY, HOUR, MINUTE } from '../recorded-market.mjs';
import { serveSignals } from '../signal-service.mjs';

const at = Date.parse('2023-03-10T12:00:00Z');
const reference = Array.from({ length: 61 }, (_, i) => ({
  at: at - HOUR + i * MINUTE, close: Math.exp(0.002 * (i % 2)), volume: 10_000,
}));
const market = { reference, referenceSource: 'Test replay', feePool: reference, feePoolSource: 'Test fee pool', feeRate: 0.005,
  liquidity: [{ at: at - HOUR, usdtSharePct: 37 }, { at, usdtSharePct: 35 }],
  mood: [{ at, value: 50 }, { at: at + DAY, value: 30 }],
  position: { lower: 0.98, upper: 1.02, capital: 10_000, feeShare: 0.1 } };

test('minute forecast uses only completed closes and refuses gaps longer than five minutes', () => {
  const base = estimateVolatility(reference, at);
  const withFuture = estimateVolatility([...reference, { at: at + MINUTE, close: 1e4 }], at);
  assert.deepEqual(withFuture, base);
  assert.ok(Math.abs(base.hourlyVariance - 60 * 0.002 ** 2) < 1e-14);
  assert.equal(estimateVolatility(reference, at + 6 * MINUTE), null);
  assert.equal(estimateVolatility(reference.filter((_, index) => index < 30 || index > 36), at), null);
});

test('modeled fees, mood and leading imbalance independently change the recommendation', () => {
  const current = evaluateSignals(market, at);
  assert.ok(current.economics.feesToLvr > 1);
  assert.equal(current.recommendation.proposedDeploymentCapBps, 8500);
  const lowFees = evaluateSignals({ ...market, feeRate: 0.0001 }, at);
  assert.ok(lowFees.economics.feesToLvr < 1);
  assert.equal(lowFees.recommendation.proposedDeploymentCapBps, 0);
  const stressed = evaluateSignals({ ...market, mood: [{ at, value: 35 }] }, at);
  assert.equal(stressed.recommendation.proposedDeploymentCapBps, 4000);
  assert.equal(stressed.economics.feesToLvr, current.economics.feesToLvr);
  const imbalanced = evaluateSignals({ ...market, liquidity: [market.liquidity[0], { at, usdtSharePct: 32 }] }, at);
  assert.equal(imbalanced.imbalance.warning, true);
  assert.equal(imbalanced.recommendation.proposedDeploymentCapBps, 0);
});

test('signal service exposes recorded signals and rejects unknown events and future requests', async (t) => {
  const server = serveSignals({ event: market }).listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/signals`;
  const valid = await fetch(`${base}?event=event&at=2023-03-10T12:00:00Z`);
  assert.equal(valid.status, 200);
  assert.equal((await valid.json()).mood.state, 'calm');
  for (const [query, status] of [['event=toString', 404], ['event=event&at=bad', 400],
    ['event=event&at=2023-03-10T12:01:00Z', 422]]) {
    const response = await fetch(`${base}?${query}`);
    assert.equal(response.status, status);
    await response.json();
  }
});
