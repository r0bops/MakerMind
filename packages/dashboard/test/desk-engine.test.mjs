import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startMarketCase, advanceMarketCase, decideMarketCase } from '../lib/market-scenarios.js';
import { GUARDRAILS, createDesk, economics, execute, routeCosts, runPass, summary } from '../lib/desk-engine.js';

const base = { price: 144, liveVol: 0.004, guardrail: GUARDRAILS.balanced, approval: { mode: 'auto', ask: [] }, elapsedHours: 0, at: 0 };
const loop = (desk, options, passes) => { let all = []; for (let i = 0; i < passes; i += 1) { const result = runPass(desk, { ...base, ...options }); desk = result.desk; all = all.concat(result.events); } return { desk, events: all }; };

test('a fresh desk is fully deployed, balanced, and equal to holding', () => {
  const totals = summary(createDesk({ price: 144 }));
  assert.ok(Math.abs(totals.value - 10_000) < 1e-6 && Math.abs(totals.hold - 10_000) < 1e-6);
  assert.ok(Math.abs(totals.baseShare - 0.5) < 0.01 && totals.idle === 0);
});

test('a volatility reading far above break-even pulls liquidity and hedges, inside the guardrail', () => {
  const start = createDesk({ price: 144 });
  assert.ok(economics(start, 0.03).breakEven < 0.03);
  const { desk, events } = loop(start, { dialVol: 0.03 }, 4);
  const totals = summary(desk);
  assert.ok(totals.deployed < 2_000, 'most liquidity is back in the vault');
  assert.ok(totals.baseShare >= GUARDRAILS.balanced.baseBand[0] - 0.01, 'the hedge stops at the band floor');
  assert.ok(events.some(({ type, payload }) => type === 'risk.verdict' && payload.status === 'VETO'), 'the oversized withdrawal is vetoed');
  assert.ok(events.filter(({ actor }) => actor === 'Executor').every(({ payload }) => payload.injected), 'dial-driven actions are tagged');
  assert.ok(!events.some(({ type }) => type === 'payment.settled'), 'no data is bought for an injected reading');
});

test('a calm reading narrows ranges and buys data inside the budget', () => {
  const { desk, events } = loop(createDesk({ price: 144 }), {}, 4);
  assert.ok(desk.venues.some(({ position }) => (position.upper - position.lower) / 144 < 0.03));
  assert.ok(desk.spent <= GUARDRAILS.balanced.dataBudget && events.some(({ type }) => type === 'payment.settled'));
});

test('manual approval holds the action until the owner decides', () => {
  const held = runPass(createDesk({ price: 144 }), { ...base, approval: { mode: 'manual', ask: [] } });
  assert.ok(held.desk.pending && !held.events.some(({ actor }) => actor === 'Executor'));
  const events = [];
  const after = execute(held.desk, held.desk.pending, { id: held.desk.pending.id, at: 0, events });
  assert.equal(after.pending, null);
  assert.ok(events.some(({ type }) => type === 'execution.receipt'));
});

test('selected approval asks only for the chosen action types', () => {
  const asked = runPass(createDesk({ price: 144 }), { ...base, approval: { mode: 'selected', ask: ['resize'] } });
  const free = runPass(createDesk({ price: 144 }), { ...base, approval: { mode: 'selected', ask: ['hedge'] } });
  assert.ok(asked.desk.pending && !free.desk.pending);
});

test('order flow moving to another venue moves liquidity, within the venue cap', () => {
  const { desk } = loop(createDesk({ price: 144, halfWidth: 0.008 }), { flowShares: [0.15, 0.7, 0.15] }, 2);
  assert.ok(desk.venues[1].share > 0.5 && desk.venues[1].share <= GUARDRAILS.balanced.maxVenueShare + 1e-9);
});

test('a patient trade rests on the book when calm and goes to the pool when volatile or urgent', () => {
  assert.equal(routeCosts(1_000, 0.002).chosen, 'rest');
  assert.equal(routeCosts(1_000, 0.03).chosen, 'pool');
  assert.notEqual(routeCosts(1_000, 0.002, { urgent: true }).chosen, 'rest');
  assert.equal(routeCosts(1_000, 0.002, { book: { takerBps: 12, halfSpreadBps: 25, fillRate: 0, waitMinutes: 5 } }).chosen, 'pool');
});

test('market scenarios leave opening capital intact and enforce owner review before the next step', () => {
  const desk = createDesk({ price: 144, capital: 600 });
  const opening = structuredClone(desk);
  const initial = startMarketCase('whipsaw', desk, { price: 144, at: 1000 }, GUARDRAILS.balanced, { mode: 'manual', ask: [] }, false);
  const awaiting = advanceMarketCase(initial);
  assert.ok(awaiting.desk.pending);
  assert.equal(advanceMarketCase(awaiting), awaiting);
  assert.deepEqual(desk, opening);
  const rejected = decideMarketCase(awaiting, false);
  assert.equal(rejected.desk.pending, null);
  assert.equal(rejected.events.some(e => e.type === 'execution.receipt'), false);
  const approved = decideMarketCase(awaiting, true);
  assert.equal(approved.events.filter(e => e.type === 'execution.receipt').length, 1);
  assert.equal(decideMarketCase(approved, true), approved);
  assert.equal(advanceMarketCase(approved).steps.length, 2);
});

test('a venue cap can justify paying to withdraw while the owner retains veto power', () => {
  const start = createDesk({ price: 144, shares: { saucerswap: 0.8, uniswap: 0.2 } });
  const { desk, events } = runPass(start, { ...base, liveVol: 0, guardrail: GUARDRAILS.balanced, approval: { mode: 'manual', ask: [] } });
  assert.equal(desk.pending.corrective, true);
  assert.ok(desk.pending.score < 0);
  assert.ok(!events.some(e => e.type === 'execution.receipt'));
  const after = execute(desk, desk.pending, { id: 'cap', at: 0, events: [] });
  const total = summary(after);
  assert.ok(total.deployed * 0.8 / total.value <= GUARDRAILS.balanced.maxVenueShare + 1e-9);
});

test('a forecast from an outside model is bought over x402 and can pull liquidity', () => {
  const desk = createDesk({ price: 100 });
  const { events, desk: after } = runPass(desk, { price: 100, liveVol: 0.004, dialVol: 0.03, dialSource: 'forecast', guardrail: GUARDRAILS.balanced, approval: { mode: 'auto', ask: [] }, at: 1 });
  const paid = events.find(({ type }) => type === 'payment.settled');
  assert.equal(paid.payload.protocol, 'x402');
  assert.deepEqual(events.find(({ type }) => type === 'signal').payload, { name: 'Hourly volatility', value: '3.0%', source: 'paid', forecast: true });
  assert.ok(events.some(({ type, payload }) => type === 'position.changed' && payload.change === 'reduce'));
  assert.ok(summary(after).deployed < summary(desk).deployed);
});
