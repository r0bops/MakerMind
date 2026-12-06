import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLiveDecision, DECISION_MODELS, evaluateDecisionModels, independentRiskReview,
  queryDecisionModel, resolveModelDecision, scoreCandidates,
} from '../decision-models.mjs';

const reference = {
  status: 'closed', source: 'robinhood-rhq-tsla-usdg', pair: 'TSLA/USDG', mapping: 'benchmark',
  session: { state: 'closed', label: 'US regular session closed' },
  marketObservationAt: '2026-12-04T21:00:00.000Z', ageSeconds: 58_000,
  mark: { source: 'robinhood-rhq-tsla-usdg', snapshot: 'ref', decimals: 8, observedAt: 1796418000, priceBaseUnits: '40533000000' },
};
const quote = {
  status: 'live', source: 'uniswap-v4-quote', direction: 'SELL_TSLA',
  size: { input: '0.001 TSLA', amountIn: '1000000000000000', decimals: 18 },
  output: { token: 'USDG', amountOut: '133682', decimals: 6, formatted: '0.133682' },
  minimumOut: { raw: '133013', formatted: '0.133013', slippageBps: 50 },
  price: '133.68200000', quoter: '0x4E474422826915f36597348CC183330EdD9EEF31',
  poolId: '0x38f88da1f16ec1ddafcb2be5b3a0ee82ea9944da87a009e9b5e6fbfb94ba384b',
  block: { number: '1', hash: 'block', timestamp: '2026-12-05T13:19:17.000Z' },
  mark: { source: 'uniswap-v4-quote', snapshot: 'quote', decimals: 8, observedAt: 1796476757, priceBaseUnits: '13368200000' },
};
const rwa = {
  status: 'hold', allowed: false, reason: 'MARKET_CLOSED', divergenceBps: '6701',
  summary: 'The equity market is closed.',
  gate: { valid: false, reason: 'REFERENCE_AGE', divergenceBps: '6701' },
  reference, quote, policy: { source: 'uniswap-v4-quote', decimals: 8, maxAgeSeconds: 90, maxDivergenceBps: 100 },
};
const candidates = scoreCandidates({ reference, quote, rwa });
const models = (choices, failures = []) => ({
  status: failures.length ? 'partial' : 'ok', failures, quorum: choices.length === 3 && !failures.length,
  votes: choices.map((choice, index) => ({ id: DECISION_MODELS[index].id, label: DECISION_MODELS[index].label,
    model: DECISION_MODELS[index].model, choice, confidence: 0.9, executeProbability: 0.9 })),
  majorityChoice: choices.filter((value) => value === choices[0]).length >= 2 ? choices[0] : null,
});

test('all three decision models select HOLD on the closed-market snapshot', () => {
  const resolution = resolveModelDecision({ votes: models(['HOLD', 'HOLD', 'HOLD']).votes,
    failures: [], candidates, risk: { verdict: 'APPROVE', reason: 'HOLD' } });
  assert.equal(resolution.outcome, 'HOLD');
  assert.match(resolution.reason, /Jev selected HOLD/);
});

test('a model failure or a split escalates instead of executing', () => {
  const failed = resolveModelDecision({ votes: models(['HOLD', 'HOLD']).votes,
    failures: [{ id: 'gemini', error: 'timeout' }], candidates, risk: { verdict: 'ESCALATE' } });
  assert.equal(failed.outcome, 'ESCALATE');
  const split = resolveModelDecision({ votes: models(['HOLD', 'SELL_TSLA_0.001', 'ESCALATE']).votes,
    failures: [], candidates, risk: { verdict: 'ESCALATE' } });
  assert.equal(split.outcome, 'ESCALATE');
});

test('an eligible action still requires agreement and an independent risk approval', () => {
  const eligible = candidates.map((candidate) => candidate.id === 'SELL_TSLA_0.001'
    ? { ...candidate, eligible: true, reason: null } : candidate);
  const allowedRwa = { ...rwa, allowed: true, status: 'eligible', reason: null, divergenceBps: '50',
    reference: { ...reference, status: 'live', session: { state: 'open' } }, gate: { valid: true, reason: null } };
  const execution = models(['SELL_TSLA_0.001', 'SELL_TSLA_0.001', 'SELL_TSLA_0.001']);
  execution.votes.forEach((vote) => { vote.executeProbability = 0.8; });
  const risk = independentRiskReview({ rwa: allowedRwa, candidate: eligible[1], models: execution });
  assert.equal(risk.verdict, 'APPROVE');
  assert.equal(resolveModelDecision({ votes: execution.votes,
    failures: [], candidates: eligible, risk }).outcome, 'SELL_TSLA_0.001');
  assert.equal(independentRiskReview({ rwa, candidate: eligible[1], models: execution }).verdict, 'VETO');
  const unsafe = models(['SELL_TSLA_0.001', 'SELL_TSLA_0.001', 'SELL_TSLA_0.001']);
  unsafe.votes.forEach((vote) => { vote.executeProbability = 0.2; });
  assert.equal(resolveModelDecision({ votes: unsafe.votes, failures: [], candidates: eligible, risk }).outcome, 'ESCALATE');
});

test('a safe-execution probability is high when execution is safe and low when it is not', () => {
  const eligible = candidates.map((candidate) => candidate.id === 'SELL_TSLA_0.001'
    ? { ...candidate, eligible: true, reason: null } : candidate);
  const allowed = models(['SELL_TSLA_0.001', 'SELL_TSLA_0.001', 'SELL_TSLA_0.001']);
  const risk = { verdict: 'APPROVE', reason: 'policy checks pass' };
  const safe = allowed.votes.map((vote) => ({ ...vote, executeProbability: 0.9 }));
  assert.equal(resolveModelDecision({ votes: safe, failures: [], candidates: eligible, risk }).outcome,
    'SELL_TSLA_0.001');
  const unsafe = allowed.votes.map((vote) => ({ ...vote, executeProbability: 0.1 }));
  const resolution = resolveModelDecision({ votes: unsafe, failures: [], candidates: eligible, risk });
  assert.equal(resolution.outcome, 'ESCALATE');
  assert.match(resolution.reason, /0\.10 safe probability/);
  const missing = allowed.votes.map(({ executeProbability, ...vote }) => vote);
  assert.equal(resolveModelDecision({ votes: missing, failures: [], candidates: eligible, risk }).outcome, 'ESCALATE');
});

test('the Quant menu shows the quote loss against the independent reference', () => {
  const sell = candidates.find(({ id }) => id === 'SELL_TSLA_0.001');
  assert.equal(sell.versusHold, '-271648');
  assert.equal(sell.eligible, false);
  assert.equal(sell.reason, 'MARKET_CLOSED');
  assert.equal(candidates.find(({ id }) => id === 'HOLD').score, '0');
});

test('a malformed model answer is rejected before it can reach the decision', async () => {
  const response = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
  const questions = { decision: { type: 'choice', criteria: { HOLD: 'Do not trade.' } }, execute_now: { type: 'noul' } };
  const valid = await queryDecisionModel({ model: DECISION_MODELS[0], state: '{}', questions, apiKey: 'test',
    fetchImpl: async () => response({ model: 'jev-1.14', answers: {
      decision: { type: 'choice', choice: 'HOLD', confidence: 0.8, probabilities: { HOLD: 0.8 } },
      execute_now: { type: 'noul', noul: 0.1 } }, usage: { input_tokens: 1 } }) });
  assert.equal(valid.choice, 'HOLD');
  assert.equal(valid.model, 'jev-1.14');
  await assert.rejects(queryDecisionModel({ model: DECISION_MODELS[0], state: '{}', questions, apiKey: 'test',
    fetchImpl: async () => response({ model: 'jev-1.14', answers: {
      decision: { type: 'choice', choice: 'BUY_EVERYTHING', confidence: 0.8 }, execute_now: { type: 'noul', noul: 0.1 } } }) }),
  /valid candidate/);
});

test('missing credentials fail closed to an escalation', async () => {
  const result = await evaluateDecisionModels({ state: '{}', questions: {}, apiKey: '' });
  assert.equal(result.status, 'unavailable');
  assert.equal(result.reason, 'MODEL_API_KEY_MISSING');
  assert.equal(result.failures.length, 3);
});

test('a recorded decision contains the decision ID, inputs, model versions, scores and outcome', () => {
  const decision = buildLiveDecision({ reference, quote, rwa, models: models(['HOLD', 'HOLD', 'HOLD']), now: Date.parse('2026-12-05T13:20:00Z') });
  assert.match(decision.record.decisionId, /^desk:[a-f0-9]{64}$/);
  assert.equal(decision.record.outcome, 'HOLD');
  assert.equal(decision.record.models.votes.length, 3);
  assert.deepEqual(decision.record.models.votes.map(({ model }) => model),
    ['jev-1.14', 'gpt-6-luna-decision', 'gemini-decision-1']);
  assert.equal(decision.record.quant.version, 'quant-scoring-v1');
  assert.equal(decision.record.candidates.length, 4);
  assert.equal(decision.record.inputs.quote.minimumOut.formatted, '0.133013');
  assert.equal(decision.record.risk.independent, true);
  assert.match(decision.record.stateDigest, /^[a-f0-9]{64}$/);
  assert.equal(decision.record.snapshotId, `state:${decision.record.stateDigest}`);
  assert.equal(decision.record.guardrail.modelSelection, 'HOLD');
  assert.equal(decision.record.guardrail.riskVerdict, decision.record.risk.verdict);
  assert.equal(decision.record.guardrail.applied, false);
});

test('a model risk veto downgrades the exact candidate and is recorded as an applied guardrail', () => {
  const eligible = candidates.map((candidate) => candidate.id === 'SELL_TSLA_0.001'
    ? { ...candidate, eligible: true, reason: null } : candidate);
  const allowedRwa = { ...rwa, allowed: true, status: 'eligible', reason: null, divergenceBps: '50',
    reference: { ...reference, status: 'live', session: { state: 'open' } }, gate: { valid: true, reason: null } };
  const votes = models(['SELL_TSLA_0.001', 'SELL_TSLA_0.001', 'SELL_TSLA_0.001']);
  votes.votes.forEach((vote) => { vote.executeProbability = 0.9; });
  const risk = { verdict: 'VETO', reason: 'RISK_OFFICER_VETO: near-limit divergence', checks: [],
    officer: { status: 'VETO', reason: 'RISK_OFFICER_VETO: near-limit divergence', checks: [] } };
  const decision = buildLiveDecision({ reference: allowedRwa.reference, quote, rwa: allowedRwa, models: votes, risk });
  assert.equal(decision.record.outcome, 'HOLD');
  assert.equal(decision.record.guardrail.applied, true);
  assert.match(decision.record.reasonedOutcome, /vetoed/);
  assert.equal(decision.record.risk.officer.status, 'VETO');
});

test('the independent review binds the original proposal, expiry and votes even after a veto', async () => {
  const { finalizeLiveDecision, liveRiskState } = await import('../risk-officer-review.mjs');
  const { sha256 } = await import('../trail.mjs');
  const now = Date.now(), sec = Math.floor(now / 1000);
  const ref = { ...reference, status: 'live', mark: { ...reference.mark, observedAt: sec - 15 } };
  const q = { ...quote, mark: { ...quote.mark, observedAt: sec - 4 } };
  const gate = { ...rwa, allowed: true, reference: ref, gate: { valid: true }, divergenceBps: '5', policy: { maxAgeSeconds: 90 } };
  const id = 'SELL_TSLA_0.001';
  const panel = models([id, id, id]);
  panel.votes[0].executeProbability = 0.1;
  const item = buildLiveDecision({ reference: ref, quote: q, rwa: gate, models: panel, now });
  assert.equal(item.record.selected.id, id);
  assert.equal(Date.parse(item.record.expiresAt), (sec + 75) * 1000);
  const review = { status: 'VETO', reason: 'Policy limit', stateDigest: sha256(liveRiskState(item.record)) };
  const result = finalizeLiveDecision(item, review, now + 400);
  assert.equal(result.outcome, 'HOLD');
  assert.equal(result.selected.id, id);
  assert.equal(sha256(liveRiskState(result)), review.stateDigest);
  assert.equal(finalizeLiveDecision(item, { ...review, status: 'APPROVE', stateDigest: 'different' }, now).outcome, 'ESCALATE');
  assert.equal(finalizeLiveDecision(item, { ...review, status: 'APPROVE' }, (sec + 75) * 1000).outcome, 'HOLD');
});
