import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GUARDRAILS, createDesk, runPass, summary } from '../lib/desk-engine.js';
import { EXAMPLE_RULES, applyChange, applyRule } from '../lib/intent.js';

const start = () => [{ ...GUARDRAILS.balanced }, { mode: 'auto', ask: [] }];

test('every example rule is understood', () => {
  for (const rule of EXAMPLE_RULES) assert.ok(applyRule(rule, ...start()), rule);
});

test('rules in plain words change the right limit', () => {
  assert.equal(applyRule('never more than 25% in one action', ...start()).guardrail.maxActionShare, 0.25);
  assert.deepEqual(applyRule('Keep the asset between 40% and 60%', ...start()).guardrail.baseBand, [0.4, 0.6]);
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

test('everyday sentences are understood, including several rules in one', () => {
  const start = [GUARDRAILS.balanced, { mode: 'auto', ask: [] }];
  assert.equal(applyRule('never move more than a quarter at once', ...start).guardrail.maxActionShare, 0.25);
  assert.equal(applyRule('Data budget 0.1 HBAR', ...start).guardrail.dataBudget, 0.1);
  assert.deepEqual(applyRule('keep me mostly in dollars', ...start).guardrail.baseBand, [0.2, 0.4]);
  assert.deepEqual(applyRule('at least 70% in stablecoins', ...start).guardrail.baseBand, [0.25, 0.3]);
  assert.equal(applyRule('auto approve everything', GUARDRAILS.balanced, { mode: 'manual', ask: [] }).approval.mode, 'auto');
  const two = applyRule('no more than half on any exchange and max 20% per trade', ...start);
  assert.equal(two.guardrail.maxVenueShare, 0.5);
  assert.equal(two.guardrail.maxActionShare, 0.2);
  const mixed = applyRule("I'm nervous about Robinhood, don't keep much there and check with me before you pull anything out", ...start);
  assert.equal(mixed.guardrail.maxVenueShare, 0.4);
  assert.deepEqual(mixed.approval, { mode: 'selected', ask: ['reduce'] });
  assert.equal(applyRule('what is the weather today', ...start), null);
});

test('a structured change is clamped to the range of the manual controls', () => {
  const result = applyChange({ understood: true, bandLowPct: null, bandHighPct: 30, maxVenueSharePct: 5, maxActionSharePct: 250, dataBudgetHbar: 9,
    approvalMode: null, askBefore: ['hedge', 'made-up'], note: '' }, GUARDRAILS.balanced, { mode: 'auto', ask: [] });
  assert.deepEqual(result.guardrail.baseBand, [0.25, 0.3]);
  assert.equal(result.guardrail.maxVenueShare, 0.2);
  assert.equal(result.guardrail.maxActionShare, 1);
  assert.equal(result.guardrail.dataBudget, 2);
  assert.deepEqual(result.approval, { mode: 'selected', ask: ['hedge'] });
  assert.equal(applyChange({ understood: false, note: 'Not a rule.' }, GUARDRAILS.balanced, { mode: 'auto', ask: [] }), null);
});
