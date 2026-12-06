import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deskVerdictPayload, reviewedDeskVerdict, prepareDeskDecision, serializeDeskHcsMessage } from '../desk-preparation.mjs';
import { assertReviewedApproval, liveRiskState, reviewDeskProposal, reviewLiveDecision, riskOfficerQuestions, deskRiskState, RISK_OFFICER_MODEL } from '../risk-officer-review.mjs';
import { sha256 } from '../trail.mjs';
import { decisionAt, scoredFixture, snapshotFixture } from './support/snapshot-evidence.mjs';

const { market, owner, vault, terms, coordination } = snapshotFixture;

function prepared({ reference = {}, proposalSequence = 14 } = {}) {
  const config = { ...market, reference: { source: 'test:exact-pair', kind: reference.kind ?? 'provider-feed', mapping: 'Synthetic fixture pair' } };
  const { snapshot, candidate } = scoredFixture(config, reference);
  const result = prepareDeskDecision({
    owner, vault, network: 'hedera:testnet', asset: 'saucerswap', action: 'reduction', terms,
    mandate: { expiry: decisionAt + 7200 }, market: config, snapshot, candidate, coordination,
    candidates: [{ id: 'HOLD', label: 'Hold', score: '0', versusHold: '0', eligible: true, reason: null },
      candidate],
    requestedExpiry: decisionAt + 3600, now: decisionAt,
  });
  return { ...result, proposal: { ...result.proposal, sequence: proposalSequence } };
}

function answer(overrides = {}) {
  const values = {
    verdict: 'APPROVE', confidence: 0.92,
    evidenceMatch: 0.95, executionSafe: 0.9, policyBreach: 0.1,
    ...overrides,
  };
  return Response.json({ model: RISK_OFFICER_MODEL.model, answers: {
    verdict: { type: 'choice', choice: values.verdict, confidence: values.confidence },
    evidence_match: { type: 'noul', noul: values.evidenceMatch },
    execution_safe: { type: 'noul', noul: values.executionSafe },
    policy_breach: { type: 'noul', noul: values.policyBreach },
  }, usage: { input_tokens: 1000 } });
}

async function review(options, response = answer()) {
  const item = prepared();
  return reviewDeskProposal({ decision: item.decision, proposal: item.proposal, apiKey: 'fixture', now: decisionAt,
    fetchImpl: async () => typeof response === 'function' ? response() : response, ...options });
}

test('the Risk Officer approves only when the model matches the evidence and supports execution', async () => {
  const result = await review();
  assert.equal(result.status, 'APPROVE');
  assert.match(result.reason, /WITHIN_POLICY/);
  assert.equal(result.candidate, snapshotFixture.candidate.id);
  assert.equal(result.model.model, RISK_OFFICER_MODEL.model);
  assert.ok(result.checks.find(({ id }) => id === 'reference-assets').pass);
  assert.ok(result.checks.find(({ id }) => id === 'proposal-bound').pass);
  assert.ok(result.model.inputDigest);
});

test('a model veto or a conflicting safety answer blocks an otherwise deterministic pass', async () => {
  const veto = await review({}, answer({ verdict: 'VETO', executionSafe: 0.2 }));
  assert.equal(veto.status, 'VETO');
  assert.match(veto.reason, /RISK_OFFICER_VETO/);
  const conflict = await review({}, answer({ verdict: 'APPROVE', executionSafe: 0.1 }));
  assert.equal(conflict.status, 'ESCALATE');
  assert.match(conflict.reason, /RISK_SAFETY_CONFLICT/);
  const breach = await review({}, answer({ verdict: 'APPROVE', policyBreach: 0.9 }));
  assert.equal(breach.status, 'VETO');
  assert.match(breach.reason, /RISK_POLICY_BREACH/);
  const mismatch = await review({}, answer({ evidenceMatch: 0.1 }));
  assert.equal(mismatch.status, 'VETO');
  assert.match(mismatch.reason, /RISK_EVIDENCE_MISMATCH/);
});

test('a mapped benchmark or changed proposal cannot be approved, even by the model', async () => {
  const benchmark = prepared({ reference: { kind: 'benchmark' } });
  const result = await reviewDeskProposal({ decision: benchmark.decision, proposal: benchmark.proposal,
    apiKey: 'fixture', now: decisionAt, fetchImpl: async () => answer() });
  assert.equal(result.status, 'VETO');
  assert.match(result.reason, /DETERMINISTIC_REFERENCE_ASSETS/);

  const changed = prepared();
  const result2 = await reviewDeskProposal({ decision: changed.decision,
    proposal: { ...changed.proposal, calldataHash: 'a'.repeat(64) }, apiKey: 'fixture', now: decisionAt,
    fetchImpl: async () => answer() });
  assert.equal(result2.status, 'VETO');
  assert.match(result2.reason, /DETERMINISTIC_PROPOSAL_BOUND/);
});

test('a favorable model cannot approve a losing, unpriced or ineligible reduction', async () => {
  for (const override of [{ score: '-12345' }, { score: '0' }, { score: null }, { eligible: false },
    { scoreInput: { version: 2 } }]) {
    const item = prepared();
    Object.assign(item.decision.candidate, override);
    const result = await review({ decision: item.decision, proposal: item.proposal });
    assert.equal(result.status, 'VETO');
    assert.match(result.reason, /DETERMINISTIC_POSITIVE_REDUCTION_SCORE/);
  }
});

test('an unavailable, malformed or unkeyed model response fails closed to escalation', async () => {
  const unavailable = await review({}, Response.json({ error: { message: 'timeout' } }, { status: 503 }));
  assert.equal(unavailable.status, 'ESCALATE');
  assert.match(unavailable.reason, /RISK_REVIEW_UNAVAILABLE/);
  const malformed = await review({}, Response.json({ model: RISK_OFFICER_MODEL.model, answers: {} }));
  assert.equal(malformed.status, 'ESCALATE');
  assert.match(malformed.reason, /RISK_REVIEW_UNAVAILABLE/);
  const noKey = await reviewDeskProposal({ decision: prepared().decision, proposal: prepared().proposal,
    apiKey: '', now: decisionAt, fetchImpl: async () => answer() });
  assert.equal(noKey.status, 'ESCALATE');
  assert.match(noKey.reason, /RISK_REVIEW_UNAVAILABLE|OPENCODE_API_KEY/);
});

test('the verdict payload binds the proposal sequence, decision, calldata hash, digest, fingerprint and expiry', () => {
  const item = prepared();
  const payload = deskVerdictPayload(item.decision, 14, { status: 'VETO', reason: 'RISK_OFFICER_VETO: test evidence' });
  assert.equal(payload.proposalSequence, 14);
  assert.equal(payload.decisionId, item.decision.id);
  assert.equal(payload.candidate, item.decision.candidate.id);
  assert.equal(payload.calldataHash, item.proposal.calldataHash);
  assert.equal(payload.evidenceDigest, item.decision.snapshotDigest);
  assert.deepEqual(payload.quant, { version: item.decision.quant.version,
    sha256: item.decision.quant.sha256, commit: item.decision.quant.commit });
  assert.equal(payload.expiresAt, item.decision.expiresAt);
  assert.equal(payload.nonce, item.decision.terms.nonce);
  payload.reviewer = 'gemini-decision-1';
  const message = serializeDeskHcsMessage(payload, `${coordination.riskInbound}@${coordination.risk}`);
  assert.ok(Buffer.byteLength(message) <= 1024);
});

test('long reviewer explanations keep their full digest and exact terms in one HCS message', () => {
  const { decision } = prepared();
  const reason = 'RISK_REVIEW_UNAVAILABLE: ' + 'Provider did not return a valid answer. '.repeat(12);
  const review = { status: 'ESCALATE', reason, model: RISK_OFFICER_MODEL };
  const payload = reviewedDeskVerdict(decision, 18, review);
  assert.equal(payload.reason, 'RISK_REVIEW_UNAVAILABLE');
  assert.equal(payload.reviewDigest, sha256(review));
  assert.equal(payload.calldataHash, deskVerdictPayload(decision, 18, review).calldataHash);
  assert.equal(payload.status, 'ESCALATE');
  assert.ok(Buffer.byteLength(serializeDeskHcsMessage(payload, `${coordination.riskInbound}@${coordination.risk}`)) <= 1024);
});

test('the reviewer state and questions describe the exact assets, limits and action', () => {
  const item = prepared();
  const state = deskRiskState({ decision: item.decision, proposal: item.proposal });
  assert.equal(state.decisionId, item.decision.id);
  assert.equal(state.candidate.id, item.decision.candidate.id);
  assert.equal(state.candidate.versusHold, item.decision.candidate.scoreOutput.versusHold);
  assert.deepEqual(state.quantMenu.map(({ id }) => id), ['HOLD', 'reduce-50bps']);
  assert.equal(state.evidence.reference.kind, 'provider-feed');
  assert.equal(state.evidence.quote.price, item.decision.snapshot.quote.price);
  assert.equal(state.evidence.policy.maxDivergenceBps, item.decision.snapshot.policy.maxDivergenceBps);
  const questions = riskOfficerQuestions(state);
  assert.deepEqual(Object.keys(questions.verdict.criteria), ['APPROVE', 'VETO', 'ESCALATE']);
  assert.equal(questions.execute_now, undefined);
  assert.equal(questions.execution_safe.type, 'noul');
});

test('a live decision built while a source is down escalates and does not throw', async () => {
  // The reference is unavailable and the candidates carry undefined fields, as
  // they do when the price source cannot be reached.
  const record = { decisionId: `desk:${'b'.repeat(64)}`, network: 'robinhood:testnet', asset: 'TSLA/USDG', venue: 'Uniswap v4',
    expiresAt: '2026-12-06T12:00:00.000Z', stateDigest: undefined,
    selected: { id: 'HOLD', label: 'Hold', type: 'HOLD', score: undefined, versusHold: undefined, eligible: true, reason: undefined },
    candidates: [{ id: 'HOLD', type: 'HOLD', score: undefined, eligible: true }],
    inputs: { reference: { status: 'unavailable', error: 'fetch failed', mark: undefined }, quote: undefined, hedera: undefined },
    gate: { allowed: false, reason: 'REFERENCE_UNAVAILABLE', divergenceBps: undefined } };
  assert.doesNotThrow(() => sha256(liveRiskState(record)));
  const review = await reviewLiveDecision({ record, apiKey: 'test', fetchImpl: async () => { throw new Error('model offline'); } });
  assert.equal(review.status, 'ESCALATE');
  assert.match(review.reason, /RISK_REVIEW_UNAVAILABLE/);
  assert.match(review.stateDigest, /^[a-f0-9]{64}$/);
});


test('the Risk signing boundary reproduces the verdict for the indexed Analyst sequence', async () => {
  const item = prepared();
  const proposal = { ...item.proposal, sequence: 41, actor: item.decision.coordination.analyst };
  const review = await reviewDeskProposal({ decision: item.decision, proposal, apiKey: 'fixture', now: decisionAt, fetchImpl: async () => answer() });
  const record = { decision: item.decision, riskReview: review, verdict: reviewedDeskVerdict(item.decision, 41, review) };
  assert.equal(record.verdict.reviewDigest, sha256(JSON.parse(JSON.stringify(review))));
  assert.doesNotThrow(() => assertReviewedApproval(record, proposal, decisionAt));
  for (const riskReview of [undefined, { ...review, model: { ...review.model, executionSafe: 0.2 } },
    { ...review, model: { ...review.model, executionSafe: null } }, { ...review, model: { ...review.model, inputDigest: 'x' } }]) {
    assert.throws(() => assertReviewedApproval({ ...record, riskReview }, proposal, decisionAt));
  }
  assert.throws(() => assertReviewedApproval(record, { ...proposal, sequence: 42 }, decisionAt), /indexed/);
  assert.throws(() => assertReviewedApproval(record, { ...proposal, actor: item.decision.coordination.risk }, decisionAt), /indexed/);
  assert.throws(() => assertReviewedApproval({ ...record, verdict: { ...record.verdict, reason: 'changed' } }, proposal, decisionAt), /verdict/);
  assert.throws(() => assertReviewedApproval(record, proposal, decisionAt + 7210));
});
