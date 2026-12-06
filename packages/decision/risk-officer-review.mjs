// Independent AI Risk Officer for the live desk.
//
// The Analyst proposes, the deterministic Quant scores, and this reviewer uses
// Gemini Decision through OpenCode Go to answer typed questions about the exact
// immutable proposal. The reviewer cannot invent or change a decision ID,
// candidate, calldata, Quant fingerprint, evidence digest or expiry: it reads
// the prepared values and returns only APPROVE, VETO or ESCALATE with a reason
// derived from its answers and the pinned evidence.
//
// The deterministic checks remain mandatory. They run first, are returned with
// the model answer, and cannot be overridden by an affirmative model vote.
import { hasPositiveReductionScore } from './desk-risk.mjs';
import { isExecutableReferenceKind } from './hedera-market.mjs';
import { deskProposalPayload, reviewedDeskVerdict } from './desk-preparation.mjs';
import { inspectDecisionFreshness } from './desk-freshness.mjs';
import { MODEL_PROMPT_VERSION, SYSTEM_ONE_ENDPOINT, loadOpenCodeKey } from './decision-models.mjs';
import { canonical, sha256 } from './trail.mjs';

export const RISK_OFFICER_MODEL = Object.freeze({
  id: 'risk-officer-gemini',
  label: 'Gemini Decision (Risk Officer)',
  model: 'gemini-decision-1',
  role: 'risk-officer',
});

export const RISK_PROMPT_VERSION = 'makermind-risk-officer-v1';
const SAFE = 0.5;
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const probability = (value) => Number.isFinite(value) ? Number(value.toFixed(4)) : null;
const short = (value, length = 12) => typeof value === 'string' && value.length > length
  ? `${value.slice(0, length)}…` : value ?? 'unavailable';

function pick(value, keys) {
  if (!value) return null;
  return Object.fromEntries(keys.filter((key) => value[key] != null).map((key) => [key, value[key]]));
}

function snapshotEvidence(snapshot) {
  if (!snapshot) return null;
  return {
    digest: snapshot.digest ?? null,
    status: snapshot.status ?? null,
    reason: snapshot.reason ?? null,
    expiresAt: snapshot.expiresAt ?? null,
    decisionBlock: snapshot.decisionBlock ?? null,
    reference: pick(snapshot.reference, ['source', 'kind', 'mapping', 'price', 'priceBaseUnits',
      'observedAt', 'fetchedAt', 'observationKind', 'snapshot']),
    quote: pick(snapshot.quote, ['source', 'price', 'amountIn', 'amountOut', 'minimumOut',
      'observedAt', 'deadline', 'block', 'fee']),
    pool: pick(snapshot.pool, ['id', 'source', 'fee', 'priceBaseUnits', 'price', 'liquidity', 'tick',
      'token0', 'token1']),
    custody: pick(snapshot.custody, ['serial', 'vault', 'token0', 'token1', 'fee', 'lower', 'upper',
      'liquidity', 'inRange', 'amounts']),
    policy: snapshot.policy ?? null,
  };
}

export function deskRiskState({ decision, proposal } = {}) {
  assert(decision?.id && decision?.candidate?.id, 'A prepared desk decision is required');
  const expectedProposal = deskProposalPayload(decision);
  return {
    schemaVersion: 1,
    kind: 'desk-reduction',
    ...(decision.paidSignal ? { paidSignal: decision.paidSignal } : {}),
    promptVersion: RISK_PROMPT_VERSION,
    decisionId: decision.id,
    network: decision.network,
    owner: decision.owner,
    vault: decision.vault,
    asset: decision.asset ?? null,
    action: decision.action,
    expiresAt: decision.expiresAt,
    proposal: proposal ? pick(proposal, ['sequence', 'decisionId', 'action', 'candidate', 'calldataHash',
      'nonce', 'evidenceDigest', 'expiresAt']) : pick(expectedProposal, ['candidate', 'calldataHash', 'nonce',
      'evidenceDigest', 'expiresAt']),
    candidate: pick(decision.candidate, ['id', 'label', 'calldata', 'score', 'versusHold', 'eligible', 'reason']),
    quantMenu: (decision.candidates ?? [decision.candidate]).map((item) => pick(item,
      ['id', 'label', 'score', 'versusHold', 'eligible', 'reason', 'description'])),
    terms: decision.terms,
    quant: decision.quant,
    evidence: snapshotEvidence(decision.snapshot),
    checks: decision.snapshot?.checks ?? [],
  };
}

// The state is hashed for the audit digest, and the hash accepts JSON values
// only. A record built while a source is down has undefined fields (a missing
// reference, a candidate with no reason), so they are dropped here; otherwise
// the review throws and the whole decision fails instead of escalating.
const jsonSafe = (value) => JSON.parse(JSON.stringify(value));

export function liveRiskState(record) {
  assert(record?.decisionId && record?.selected?.id, 'A live decision record is required');
  return jsonSafe({
    schemaVersion: 1,
    kind: 'live-market-decision',
    promptVersion: RISK_PROMPT_VERSION,
    decisionId: record.decisionId,
    network: record.network,
    asset: record.asset,
    venue: record.venue,
    action: record.selected.id,
    expiresAt: record.expiresAt,
    candidate: pick(record.selected, ['id', 'label', 'type', 'score', 'versusHold', 'eligible', 'reason']),
    candidates: (record.candidates ?? []).map((candidate) => pick(candidate,
      ['id', 'type', 'score', 'versusHold', 'eligible', 'reason'])),
    evidence: {
      digest: record.stateDigest ?? null,
      reference: record.inputs?.reference ?? null,
      quote: record.inputs?.quote ?? null,
      hedera: record.inputs?.hedera ?? null,
      gate: record.gate ?? null,
      policy: record.gate?.policy ?? null,
    },
    models: {
      promptVersion: record.models?.promptVersion ?? null,
      agreement: record.models?.agreement ?? null,
      quorum: record.models?.quorum ?? null,
      votes: (record.models?.votes ?? []).map((vote) => pick(vote,
        ['id', 'model', 'choice', 'confidence', 'executeProbability'])),
    },
  });
}

export function riskOfficerQuestions(state) {
  return {
    verdict: {
      type: 'choice',
      instructions: 'Review the exact MakerMind proposal. APPROVE only when the pinned evidence supports this exact action and every stated policy has headroom. VETO when a pinned input conflicts with the action, is for different assets, or breaches a limit. ESCALATE when the evidence is insufficient to rule out a material risk. Do not approve an action merely because HOLD is also available.',
      criteria: Object.fromEntries([
        ['APPROVE', 'The exact action is supported by the pinned evidence and inside every policy limit.'],
        ['VETO', 'A pinned input conflicts with the exact action, the reference is for different assets, or a stated limit is breached.'],
        ['ESCALATE', 'The evidence is incomplete, internally inconsistent, or too close to a limit for an independent approval.'],
      ]),
    },
    evidence_match: {
      type: 'noul',
      instructions: 'Is the recorded evidence about the exact assets, vault, custody position, block and action named in the proposal? Answer no when the reference maps different assets, when a digest or identity differs, or when the action is not the one in the evidence.',
    },
    execution_safe: {
      type: 'noul',
      instructions: 'Is it safe to submit the exact proposed action now, including the market session, reference observation time, quote age, price divergence, quote impact, pool depth, custody, mandate and expiry?',
    },
    policy_breach: {
      type: 'noul',
      instructions: 'Does the proposal breach or sit within 10 percent of any stated policy limit, including reference divergence, quote impact, pool depth, evidence age, mandate size, gas budget or expiry?',
    },
  };
}

function validateAnswer(answer, question, name, label) {
  assert(answer, `${label} did not answer ${name}`);
  if (question.type === 'choice') {
    assert(answer.type === 'choice' && Object.hasOwn(question.criteria, answer.choice),
      `${label} returned no valid ${name} choice`);
    assert(Number.isFinite(answer.confidence) && answer.confidence >= 0 && answer.confidence <= 1,
      `${label} returned an invalid ${name} confidence`);
    return { type: 'choice', choice: answer.choice, confidence: answer.confidence,
      probabilities: answer.probabilities ?? {} };
  }
  assert(question.type === 'noul' && answer.type === 'noul' &&
    Number.isFinite(answer.noul) && answer.noul >= 0 && answer.noul <= 1,
  `${label} returned no valid ${name} probability`);
  return { type: 'noul', noul: answer.noul };
}

export async function queryRiskOfficer({ state, questions, model = RISK_OFFICER_MODEL, apiKey,
  endpoint = SYSTEM_ONE_ENDPOINT, fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
  assert(model?.model && model?.id, 'A Risk Officer model is required');
  assert(typeof state === 'string' && state.length, 'A Risk Officer state is required');
  assert(apiKey, 'OPENCODE_API_KEY is required for the Risk Officer');
  const started = Date.now();
  const response = await fetchImpl(endpoint, {
    method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs),
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', 'user-agent': 'makermind/1.0' },
    body: JSON.stringify({ model: model.model, state, questions }),
  });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { throw new Error(`${model.label} returned non-JSON`); }
  if (!response.ok) throw new Error(`${model.label} returned HTTP ${response.status}: ${body?.error?.message ?? body?.message ?? 'unknown error'}`);
  assert(body.model === model.model, `${model.label} answered as ${body.model ?? 'an unknown model'}`);
  const answers = {
    verdict: validateAnswer(body.answers?.verdict, questions.verdict, 'verdict', model.label),
    evidenceMatch: validateAnswer(body.answers?.evidence_match, questions.evidence_match, 'evidence_match', model.label),
    executionSafe: validateAnswer(body.answers?.execution_safe, questions.execution_safe, 'execution_safe', model.label),
    policyBreach: validateAnswer(body.answers?.policy_breach, questions.policy_breach, 'policy_breach', model.label),
  };
  return {
    ...model,
    provider: 'opencode-go',
    model: body.model,
    verdict: answers.verdict.choice,
    confidence: answers.verdict.confidence,
    probabilities: answers.verdict.probabilities,
    evidenceMatch: answers.evidenceMatch.noul,
    executionSafe: answers.executionSafe.noul,
    policyBreach: answers.policyBreach.noul,
    latencyMs: Date.now() - started,
    usage: body.usage ?? null,
    inputDigest: sha256({ model: model.model, promptVersion: RISK_PROMPT_VERSION, state, questions }),
  };
}

function evidenceSummary(state) {
  const reference = state.evidence?.reference;
  const quote = state.evidence?.quote;
  const policy = state.evidence?.policy;
  const market = reference?.mark ?? reference;
  const executable = quote?.mark ?? quote;
  const referencePrice = market?.price ?? market?.priceBaseUnits ?? null;
  const quotePrice = executable?.price ?? executable?.priceBaseUnits ?? null;
  return [
    `dec ${short(state.decisionId, 12)}`,
    `cand ${state.candidate?.id ?? 'unknown'}` +
      `${state.candidate?.versusHold != null ? ` ${state.candidate.versusHold}` : ''}`,
    `ev ${short(state.evidence?.digest, 12)}`,
    reference ? `ref ${short(market?.source ?? reference.source, 16)} ${referencePrice ?? ''}` +
      `${reference.kind ? ` ${reference.kind}` : ''}` : null,
    executable && quotePrice != null ? `q ${quotePrice}` : null,
    policy?.maxDivergenceBps != null ? `lim ${policy.maxDivergenceBps}` : null,
    state.evidence?.gate?.reason ? `gate ${state.evidence.gate.reason}` : null,
  ].filter(Boolean).join('; ');
}

export function deriveRiskVerdict({ state, answer }) {
  const checks = [
    { id: 'model-verdict', pass: answer.verdict === 'APPROVE', observed: answer.verdict },
    { id: 'evidence-match', pass: answer.evidenceMatch >= SAFE, observed: probability(answer.evidenceMatch) },
    { id: 'execution-safety', pass: answer.executionSafe >= SAFE, observed: probability(answer.executionSafe) },
    { id: 'policy-headroom', pass: answer.policyBreach < SAFE, observed: probability(answer.policyBreach) },
  ];
  const evidence = evidenceSummary(state);
  if (answer.policyBreach >= SAFE) {
    return { status: 'VETO', reason: `RISK_POLICY_BREACH: breach ${probability(answer.policyBreach)}; ${evidence}`, checks };
  }
  if (answer.evidenceMatch < SAFE) {
    return { status: 'VETO', reason: `RISK_EVIDENCE_MISMATCH: match ${probability(answer.evidenceMatch)}; ${evidence}`, checks };
  }
  if (answer.verdict === 'VETO') {
    return { status: 'VETO', reason: `RISK_OFFICER_VETO; ${evidence}`, checks };
  }
  if (answer.verdict === 'ESCALATE' || answer.executionSafe < SAFE) {
    return { status: 'ESCALATE', reason: `RISK_SAFETY_CONFLICT: safe ${probability(answer.executionSafe)} verdict ${answer.verdict}; ${evidence}`,
      checks };
  }
  return { status: 'APPROVE', reason: `WITHIN_POLICY: safe ${probability(answer.executionSafe)}; ${evidence}`, checks };
}

export function deterministicDeskChecks({ decision, proposal, now = Math.floor(Date.now() / 1000) } = {}) {
  const freshness = inspectDecisionFreshness(decision, { now });
  const expected = decision?.id ? deskProposalPayload(decision) : null;
  const same = (left, right) => String(left ?? '') === String(right ?? '');
  const proposalMatches = Boolean(proposal && expected &&
    proposal.decisionId === decision.id && proposal.candidate === decision.candidate?.id &&
    same(proposal.calldataHash, expected.calldataHash) && same(proposal.nonce, expected.nonce) &&
    proposal.payment === expected.payment && proposal.quant?.version === expected.quant.version &&
    proposal.quant?.sha256 === expected.quant.sha256 && proposal.quant?.commit === expected.quant.commit && proposal.evidenceDigest === decision.snapshotDigest &&
    String(proposal.expiresAt) === String(decision.expiresAt) && proposal.action === expected.action);
  const reference = decision?.snapshot?.reference;
  return [
    { id: 'decision-current', pass: freshness.current, observed: freshness.current ? 'READY' : `${freshness.reason}: ${freshness.detail}` },
    { id: 'proposal-bound', pass: proposalMatches, observed: proposalMatches ? 'exact decision' : 'proposal differs from the decision' },
    ...(decision.paidSignal ? [{ id: 'paid-window', pass: false,
      observed: `Mapped benchmark: ${decision.paidSignal.withSignal}, worst gap ${decision.paidSignal.worstDivergenceBps} bps` }] : []),
    { id: 'positive-reduction-score', pass: hasPositiveReductionScore(decision, now),
      observed: `eligible ${decision.candidate?.eligible === true}, versus holding ${decision.candidate?.score ?? 'missing'}` },
    { id: 'reference-timestamp', pass: reference?.observationKind === 'provider-timestamp',
      observed: reference?.observationKind ?? 'missing provider observation kind' },
    { id: 'reference-assets', pass: isExecutableReferenceKind(reference?.kind),
      observed: reference ? `kind ${reference.kind}` : 'missing reference kind' },
  ];
}

function hardFailure(checks) {
  const failed = checks.filter(({ pass }) => !pass);
  if (!failed.length) return null;
  const fatal = failed.find(({ id }) => ['decision-current', 'proposal-bound', 'reference-assets'].includes(id)) ?? failed[0];
  return { status: 'VETO', reason: `DETERMINISTIC_${fatal.id.toUpperCase().replaceAll('-', '_')}: ${fatal.observed}` };
}

// Recheck the independently indexed proposal, response and policy at the signing boundary.
export function assertReviewedApproval(prepared, proposal, now = Math.floor(Date.now() / 1000)) {
  const { decision, verdict, riskReview: review } = prepared;
  assert(review?.status === 'APPROVE' && review.model?.provider === 'opencode-go' &&
    review.promptVersion === RISK_PROMPT_VERSION, 'The Risk Officer signing an approval requires a successful model review');
  assert(proposal?.actor === decision.coordination.analyst && proposal.sequence === verdict.proposalSequence,
    'The approval must answer the indexed Analyst proposal');
  const state = deskRiskState({ decision, proposal });
  const questions = riskOfficerQuestions(state);
  const expectedInput = sha256({ model: review.model.model, promptVersion: RISK_PROMPT_VERSION, state: canonical(state), questions });
  assert(review.stateDigest === sha256(state) && review.model.inputDigest === expectedInput,
    'The Risk Officer reviewed different inputs or a different proposal sequence');
  const values = [review.model.evidenceMatch, review.model.executionSafe, review.model.policyBreach];
  assert(review.model.verdict === 'APPROVE' && values.every(n => Number.isFinite(n) && n >= 0 && n <= 1),
    'The affirmative model response is missing or malformed');
  const result = deriveRiskVerdict({ state, answer: review.model });
  assert(result.status === 'APPROVE' && result.reason === review.reason, 'The model answers do not support the approval');
  const blocked = hardFailure(deterministicDeskChecks({ decision, proposal, now }));
  assert(!blocked, blocked?.reason);
  const expectedVerdict = reviewedDeskVerdict(decision, proposal.sequence, review);
  assert(canonical(expectedVerdict) === canonical(verdict), 'The HCS verdict differs from the reviewed approval');
}

export async function reviewDeskProposal({ decision, proposal, model = RISK_OFFICER_MODEL, apiKey,
  fetchImpl, endpoint, timeoutMs, now = Math.floor(Date.now() / 1000) } = {}) {
  const state = deskRiskState({ decision, proposal });
  const questions = riskOfficerQuestions(state);
  const deterministic = deterministicDeskChecks({ decision, proposal, now });
  let answer;
  let failure = null;
  try {
    answer = await queryRiskOfficer({ state: canonical(state), questions, model, apiKey: apiKey ?? loadOpenCodeKey(),
      fetchImpl, endpoint, timeoutMs });
  } catch (error) {
    failure = error.message;
  }
  const modelVerdict = answer ? deriveRiskVerdict({ state, answer }) : {
    status: 'ESCALATE', reason: `RISK_REVIEW_UNAVAILABLE: ${failure ?? 'no validated answer'}`,
    checks: [{ id: 'model-response', pass: false, observed: failure ?? 'unavailable' }],
  };
  const blocked = hardFailure(deterministic);
  const status = blocked?.status ?? modelVerdict.status;
  const reason = blocked?.reason ?? modelVerdict.reason;
  const result = {
    schemaVersion: 1,
    promptVersion: RISK_PROMPT_VERSION,
    decisionId: decision.id,
    candidate: decision.candidate.id,
    evidenceDigest: decision.snapshotDigest,
    quant: decision.quant,
    expiresAt: decision.expiresAt,
    status,
    reason,
    checks: [
      ...deterministic.map((check) => ({ ...check, source: 'deterministic' })),
      ...modelVerdict.checks.map((check) => ({ ...check, source: 'model' })),
    ],
    deterministic: { status: blocked?.status ?? 'APPROVE', reason: blocked?.reason ?? null },
    model: answer ? {
      id: answer.id, label: answer.label, model: answer.model, provider: answer.provider,
      verdict: answer.verdict, confidence: answer.confidence, probabilities: answer.probabilities,
      evidenceMatch: answer.evidenceMatch, executionSafe: answer.executionSafe,
      policyBreach: answer.policyBreach, latencyMs: answer.latencyMs, usage: answer.usage,
      inputDigest: answer.inputDigest, modelVerdict: modelVerdict.status, modelReason: modelVerdict.reason,
    } : { id: model.id, label: model.label, model: model.model, error: failure ?? 'unavailable' },
    stateDigest: sha256(state),
    reviewedAt: new Date(now * 1000).toISOString(),
  };
  return result;
}

export async function reviewLiveDecision({ record, apiKey, model = RISK_OFFICER_MODEL,
  fetchImpl, endpoint, timeoutMs, scenario = false } = {}) {
  const state = liveRiskState(record);
  const questions = riskOfficerQuestions(state);
  if (scenario) {
    questions.verdict.instructions += ' Evaluate the proposed behavior within the displayed simulation, replay or testnet quote. This review has no signing authority.';
    questions.evidence_match.instructions = 'Do the displayed scenario, asset, price, limits and observed action support the proposed behavior within this case?';
    questions.execution_safe.instructions = 'Is the selected behavior appropriate within this read-only scenario under its displayed limits?';
  }
  try {
    const answer = await queryRiskOfficer({ state: JSON.stringify(state), questions, model,
      apiKey: apiKey ?? loadOpenCodeKey(), fetchImpl, endpoint, timeoutMs });
    const derived = deriveRiskVerdict({ state, answer });
    return {
      ...derived,
      status: derived.status,
      kind: 'model-only',
      model: { id: answer.id, label: answer.label, model: answer.model, provider: answer.provider,
        verdict: answer.verdict, confidence: answer.confidence, evidenceMatch: answer.evidenceMatch,
        executionSafe: answer.executionSafe, policyBreach: answer.policyBreach,
        latencyMs: answer.latencyMs, usage: answer.usage, inputDigest: answer.inputDigest },
      stateDigest: sha256(state),
      reviewedAt: new Date().toISOString(),
    };
  } catch (error) {
    return {
      status: 'ESCALATE',
      reason: `RISK_REVIEW_UNAVAILABLE: ${error.message}`,
      checks: [{ id: 'model-response', pass: false, observed: error.message, source: 'model' }],
      kind: 'model-only',
      model: { id: model.id, label: model.label, model: model.model, error: error.message },
      stateDigest: sha256(state),
      reviewedAt: new Date().toISOString(),
    };
  }
}

// A deterministic veto always wins. An actionable candidate cannot use an AI
// approval to bypass a failed freshness, custody or reference check. A model
// veto or escalation downgrades an otherwise approved action.
export function mergeRiskReview(deterministicRisk, review, candidate) {
  const actionable = candidate && !['HOLD', 'ESCALATE'].includes(candidate.id);
  const base = { ...deterministicRisk, independent: true, officer: review ?? null };
  if (!actionable) return base;
  if (deterministicRisk?.verdict !== 'APPROVE') return base;
  if (!review || !['APPROVE', 'VETO', 'ESCALATE'].includes(review.status)) {
    return { ...base, verdict: 'ESCALATE', reason: 'No valid independent verdict for this proposal.' };
  }
  if (review.status === 'VETO' || review.status === 'ESCALATE') {
    return {
      ...base,
      verdict: review.status,
      reason: review.reason,
      checks: [...(deterministicRisk?.checks ?? []), ...(review.checks ?? [])],
      officer: review,
    };
  }
  return { ...base, checks: [...(deterministicRisk?.checks ?? []), ...(review.checks ?? [])], officer: review };
}

export function finalizeLiveDecision(provisional, review, now = Date.now()) {
  const { record } = provisional;
  const bound = review?.stateDigest === sha256(liveRiskState(record));
  const risk = mergeRiskReview(provisional.risk, bound ? review : null, record.selected);
  const actionable = !['HOLD', 'ESCALATE'].includes(record.selected.id);
  let outcome = record.selected.id;
  let reason = record.reasonedOutcome;
  if (actionable && risk.verdict !== 'APPROVE') {
    outcome = risk.verdict === 'VETO' ? 'HOLD' : 'ESCALATE';
    reason = risk.reason;
  } else if (actionable && !(Date.parse(record.expiresAt) > now)) {
    outcome = 'HOLD';
    reason = 'The market inputs expired before the review finished. Refresh the decision.';
  }
  return { ...record, outcome, reasonedOutcome: reason, riskOfficer: bound ? review : null,
    risk: { ...risk, deterministic: provisional.risk }, authorization: 'read-only',
    guardrail: { ...record.guardrail, riskVerdict: risk.verdict, outcome, reason,
      applied: outcome !== record.guardrail.modelSelection } };
}
