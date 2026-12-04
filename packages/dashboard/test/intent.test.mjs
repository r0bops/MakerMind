import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GUARDRAILS, createDesk, runPass, summary } from '../lib/desk-engine.js';
import { EXAMPLE_RULES, applyRule } from '../lib/intent.js';

const start = () => [{ ...GUARDRAILS.balanced }, { mode: 'auto', ask: [] }];

test('every example rule is understood', () => {
  for (const rule of EXAMPLE_RULES) assert.ok(applyRule(rule, ...start()), rule);
});

test('rules in plain words change the right limit', () => {
  assert.equal(applyRule('never more than 25% in one action', ...start()).guardrail.maxActionShare, 0.25);
  assert.deepEqual(applyRule('Keep the stock token between 40% and 60%', ...start()).guardrail.baseBand, [0.4, 0.6]);
  assert.equal(applyRule('At most 50% on one venue', ...start()).guardrail.maxVenueShare, 0.5);
  assert.deepEqual(applyRule('ask me before hedges', ...start()).approval, { mode: 'selected', ask: ['hedge'] });
  assert.equal(applyRule('ask me every time', ...start()).approval.mode, 'manual');
  assert.equal(applyRule('conservative', ...start()).guardrail.label, 'Conservative');
  assert.equal(applyRule('what is the weather', ...start()), null);
});

test('a desk set up on two venues leaves the third empty and still runs', () => {
  let desk = createDesk({ price: 140, capital: 50_000, shares: { saucerswap: 0.5, robinhood: 0.5 } });
  assert.ok(Math.abs(summary(desk).value - 50_000) < 1e-6);
  for (let i = 0; i < 4; i += 1) desk = runPass(desk, { price: 140, liveVol: 0.004, guardrail: GUARDRAILS.balanced, approval: { mode: 'auto', ask: [] }, flowShares: [0.5, 0.5, 0], elapsedHours: 0.01, at: 0 }).desk;
  assert.equal(desk.venues[2].position.liquidity, 0);
  assert.ok(Number.isFinite(summary(desk).value) && Number.isFinite(desk.fees));
});
