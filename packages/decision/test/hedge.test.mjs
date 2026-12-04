import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sizeHedge } from '../hedge.mjs';

const price = {
  decisionAt: 100,
  policy: { maxAgeSeconds: 60, maxDivergenceBps: 100, decimals: 6, source: 'pool' },
  mark: { source: 'pool', observedAt: 100, snapshot: 'block:1', priceBaseUnits: '1000000', decimals: 6 },
  reference: { source: 'reference', observedAt: 100, snapshot: 'trade:1', priceBaseUnits: '1000000', decimals: 6 },
};
const mandate = { decimals: 6, targetBaseBps: 6000, bandBps: 500, slippageBps: 20, maxQuoteLossBps: 250,
  stressMoveBps: 1000, inputIncrement: '1000', maxInput: '20000000' };
const balances = { base: '40000000', quote: '16000000' };
const bid = (netBps) => async (_, input) => (input * netBps / 10000n).toString();

test('chooses the lower all-in cost and sizes the minimum increment that reaches the band at minimum output', async () => {
  const routes = [{ id: 'nominally-better', quote: bid(9990n), fee: '140000' },
    { id: 'cheaper', quote: bid(9950n), fee: '20000' }];
  const { selected } = await sizeHedge({ balances, price, mandate, routes });
  assert.equal(selected.id, 'cheaper');
  assert.equal(selected.direction, 'SELL_BASE');
  assert.equal(selected.worstBps, 6499n);
  const preceding = selected.input - BigInt(mandate.inputIncrement);
  const received = BigInt(await routes[1].quote('SELL_BASE', preceding));
  const receiveMinimum = (received * 9980n + 9999n) / 10000n;
  assert.ok((40000000n - preceding) * 10000n > (56000000n - preceding + receiveMinimum) * 6500n);
});

test('low stress makes a trade uneconomic and a stale reference prevents even requesting a quote', async () => {
  let quoted = 0;
  const routes = [{ id: 'dex', fee: '100000', quote: async (_, input) => {
    quoted++;
    return (input * 9950n / 10000n).toString();
  } }];
  const uneconomic = await sizeHedge({ balances, price, mandate: { ...mandate, stressMoveBps: 25 }, routes });
  assert.equal(uneconomic.reason, 'COST_EXCEEDS_RISK_REDUCTION');
  assert.ok(quoted > 0);
  quoted = 0;
  const headline = await sizeHedge({ balances, price: { ...price, decisionAt: 190, mark: { ...price.mark, observedAt: 190 } }, mandate, routes });
  assert.equal(headline.reason, 'REFERENCE_AGE');
  assert.equal(quoted, 0);
});

test('underweight inventory buys to the lower edge and a cap can make that hedge unavailable', async () => {
  const amounts = { base: '30000000', quote: '46000000' };
  const routes = [{ id: 'dex', quote: bid(9970n), fee: '20000' }];
  const result = await sizeHedge({ balances: amounts, price, mandate, routes });
  assert.equal(result.selected.direction, 'BUY_BASE');
  assert.equal(result.selected.worstBps, 5500n);
  const capped = await sizeHedge({ balances: amounts, price, mandate: { ...mandate, maxInput: '50000' }, routes });
  assert.equal(capped.routes[0].reason, 'BAND_UNREACHABLE_WITHIN_CAP');
});
