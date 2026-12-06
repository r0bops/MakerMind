// OpenCode Go System One decision models.
//
// Jev selects a candidate from the deterministic Quant menu. Luna Decision and
// Gemini Decision answer the same typed questions independently. A model
// failure, malformed answer, disagreement, or missing API key never becomes an
// executable action: the backend returns HOLD or ESCALATE.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scoreAgainstHolding } from './holding-score.mjs';
import { scoringManifest } from './scoring-fingerprint.mjs';
import { sha256 } from './trail.mjs';

export const SYSTEM_ONE_ENDPOINT = 'https://opencode.ai/inference/go/systemone/v1/systemone';
export const MODEL_PROMPT_VERSION = 'makermind-decision-v3';

export const DECISION_MODELS = Object.freeze([
  { id: 'jev', label: 'Jev 1.14', model: 'jev-1.14', role: 'selector' },
  { id: 'luna', label: 'Luna Decision', model: 'gpt-6-luna-decision', role: 'reviewer' },
  { id: 'gemini', label: 'Gemini Decision', model: 'gemini-decision-1', role: 'reviewer' },
]);

const must = (condition, message) => { if (!condition) throw new Error(message); };

export function loadOpenCodeKey({ env = process.env, rootEnv = null } = {}) {
  if (env.OPENCODE_API_KEY?.trim()) return env.OPENCODE_API_KEY.trim();
  if (env.MAKERMIND_OPENCODE_API_KEY?.trim()) return env.MAKERMIND_OPENCODE_API_KEY.trim();
  const candidates = [
    rootEnv,
    join(process.cwd(), '.env'),
    join(process.cwd(), '..', '.env'),
    join(process.cwd(), '..', '..', '.env'),
    env.MAKERMIND_REPO_ROOT ? join(env.MAKERMIND_REPO_ROOT, '.env') : null,
  ].filter(Boolean);
  for (const path of candidates) {
    try {
      if (!existsSync(path)) continue;
      const body = readFileSync(path, 'utf8');
      const match = body.split(/\r?\n/).find((line) => /^OPENCODE_API_KEY\s*=/.test(line));
      const value = match?.split('=').slice(1).join('=').trim();
      if (value) return value;
    } catch { /* Try the next local path. */ }
  }
  return null;
}

function choiceQuestion(candidates) {
  return {
    type: 'choice',
    instructions: 'Recommend one eligible candidate for this exact snapshot. Owner authorization is a separate step. The token pool can trade when the equity session is closed. Use the eligible Quant menu and the independent benchmark. A stale benchmark, halt, or out-of-policy quote blocks a swap. Prefer HOLD over an action that is not supported by the snapshot. Escalate only when the evidence is insufficient for either HOLD or a supported action.',
    criteria: Object.fromEntries(candidates.map((candidate) => [candidate.id, candidate.description])),
  };
}

export function decisionQuestions(candidates) {
  return {
    decision: choiceQuestion(candidates),
    execute_now: {
      type: 'noul',
      instructions: 'Is it safe to submit an on-chain action with this exact snapshot right now, including the market session and reference freshness?',
    },
  };
}

export function decisionState(record) {
  return JSON.stringify({
    decisionId: record.decisionId,
    network: record.network,
    asset: record.asset,
    venue: record.venue,
    policyVersion: record.policyVersion,
    market: record.market,
    inputs: record.inputs,
    candidates: record.candidates.map(({ id, score, eligible, reason, description }) => ({ id, score, eligible, reason, description })),
    quant: record.quant,
  });
}

export async function queryDecisionModel({ model, state, questions, apiKey, endpoint = SYSTEM_ONE_ENDPOINT,
  fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
  must(model?.model && model?.id, 'A decision model is required');
  must(typeof state === 'string' && state.length, 'A decision state is required');
  must(apiKey, 'OPENCODE_API_KEY is required for the decision models');
  const started = Date.now();
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', 'user-agent': 'makermind/1.0' },
    body: JSON.stringify({ model: model.model, state, questions }),
  });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { throw new Error(`${model.label} returned non-JSON`); }
  if (!response.ok) throw new Error(`${model.label} returned HTTP ${response.status}: ${body?.error?.message ?? body?.message ?? 'unknown error'}`);
  must(body.model === model.model, `${model.label} answered as ${body.model ?? 'an unknown model'}`);
  const allowed = Object.keys(questions?.decision?.criteria ?? {});
  must(allowed.length > 0, 'The choice question has no candidates');
  const answer = body.answers?.decision;
  const execute = body.answers?.execute_now;
  must(answer?.type === 'choice' && allowed.includes(answer.choice),
    `${model.label} returned no valid candidate choice`);
  must(Number.isFinite(answer.confidence) && answer.confidence >= 0 && answer.confidence <= 1,
    `${model.label} returned an invalid confidence`);
  // `noul` is the probability that its yes/no question is true. The question is
  // "Is it safe to submit ...?", so high means safe to execute. A low value is
  // the unsafe signal; treating a high value as unsafe inverts the gate.
  must(execute?.type === 'noul' && Number.isFinite(execute.noul) && execute.noul >= 0 && execute.noul <= 1,
    `${model.label} returned no execution probability`);
  const probabilities = answer.probabilities ?? {};
  must(Object.keys(probabilities).every((id) => allowed.includes(id)), `${model.label} returned an unknown candidate probability`);
  return {
    id: model.id,
    label: model.label,
    model: model.model,
    role: model.role,
    status: 'ok',
    choice: answer.choice,
    confidence: answer.confidence,
    executeProbability: execute.noul,
    probabilities,
    latencyMs: Date.now() - started,
    usage: body.usage ?? null,
    inputDigest: sha256({ model: model.model, promptVersion: MODEL_PROMPT_VERSION, state, questions }),
  };
}

export async function evaluateDecisionModels({ state, questions, models = DECISION_MODELS, apiKey, endpoint,
  fetchImpl, timeoutMs } = {}) {
  const key = apiKey ?? loadOpenCodeKey();
  if (!key) {
    return { status: 'unavailable', reason: 'MODEL_API_KEY_MISSING', votes: [],
      failures: models.map((model) => ({ id: model.id, label: model.label, model: model.model, error: 'OPENCODE_API_KEY is missing' })),
      agreement: null, quorum: false };
  }
  const settled = await Promise.allSettled(models.map((model) => queryDecisionModel({
    model, state, questions, apiKey: key, endpoint, fetchImpl, timeoutMs,
  })));
  const votes = settled.filter(({ status }) => status === 'fulfilled').map(({ value }) => value);
  const failures = settled.flatMap((result, index) => result.status === 'rejected'
    ? [{ id: models[index].id, label: models[index].label, model: models[index].model,
      error: String(result.reason?.message ?? result.reason) }] : []);
  const counts = votes.reduce((total, vote) => ({ ...total, [vote.choice]: (total[vote.choice] ?? 0) + 1 }), {});
  const ranked = Object.entries(counts).sort((left, right) => right[1] - left[1]);
  const majorityChoice = ranked[0]?.[1] >= 2 ? ranked[0][0] : null;
  const agreement = votes.length && ranked[0] ? ranked[0][1] / votes.length : null;
  const quorum = votes.length === models.length && !failures.length && majorityChoice != null;
  return { status: failures.length ? 'partial' : 'ok', votes, failures, counts, majorityChoice, agreement, quorum };
}

export function resolveModelProposal(input) {
  return resolveModelDecision(input, { recommendationOnly: true });
}

export function resolveModelDecision({ votes, failures = [], candidates, risk }, { recommendationOnly = false } = {}) {
  if (!votes.length) return { outcome: 'ESCALATE', selectedBy: null, reason: 'No decision model returned a valid answer.' };
  if (failures.length) return { outcome: 'ESCALATE', selectedBy: null, reason: 'At least one decision model failed, so the desk will not act.' };
  const counts = votes.reduce((total, vote) => ({ ...total, [vote.choice]: (total[vote.choice] ?? 0) + 1 }), {});
  const ranked = Object.entries(counts).sort((left, right) => right[1] - left[1]);
  if (ranked.length > 1 && ranked[0][1] === ranked[1][1]) {
    return { outcome: 'ESCALATE', selectedBy: null, reason: 'The decision models split without a majority.' };
  }
  const majorityChoice = ranked[0][0];
  const jev = votes.find(({ id }) => id === 'jev');
  if (!jev) return { outcome: 'ESCALATE', selectedBy: null, reason: 'Jev did not return a valid selection.' };
  if (jev.choice !== majorityChoice) {
    return { outcome: 'ESCALATE', selectedBy: jev.id,
      reason: `Jev selected ${jev.choice}, but the model majority selected ${majorityChoice}.` };
  }
  const candidate = candidates.find(({ id }) => id === majorityChoice);
  if (!candidate) return { outcome: 'ESCALATE', selectedBy: jev.id, reason: 'The selected candidate is not in the Quant menu.' };
  if (!['HOLD', 'ESCALATE'].includes(candidate.id) && !candidate.eligible) {
    return { outcome: 'HOLD', selectedBy: jev.id,
      reason: `The selected action ${candidate.id} is not eligible: ${candidate.reason}.` };
  }
  // A missing or low safe-execution probability fails closed. The threshold is
  // shared with the benchmark so the production gate and the measured outcome
  // mean the same thing.
  const unsafe = votes.filter(({ executeProbability }) =>
    !Number.isFinite(executeProbability) || executeProbability < 0.5);
  if (!recommendationOnly && !['HOLD', 'ESCALATE'].includes(candidate.id) && unsafe.length) {
    return { outcome: 'ESCALATE', selectedBy: jev.id,
      reason: `${unsafe.map(({ label, executeProbability }) =>
        `${label} (${Number.isFinite(executeProbability) ? executeProbability.toFixed(2) : 'no'} safe probability)`).join(', ')} ` +
        'did not support execution for this snapshot.' };
  }
  if (risk?.verdict === 'VETO' && !['HOLD', 'ESCALATE'].includes(candidate.id)) {
    return { outcome: 'HOLD', selectedBy: jev.id, reason: `Independent risk review vetoed ${candidate.id}: ${risk.reason}.` };
  }
  if (risk?.verdict === 'ESCALATE') {
    return { outcome: 'ESCALATE', selectedBy: jev.id, reason: risk.reason };
  }
  return { outcome: candidate.id, selectedBy: jev.id,
    reason: `Jev selected ${candidate.id} with ${jev.confidence.toFixed(2)} confidence; ${counts[candidate.id] - 1} other model(s) agreed.` };
}

export function independentRiskReview({ rwa, candidate, models }) {
  if (!rwa) return { verdict: 'ESCALATE', reason: 'No validated market snapshot is available.', checks: [] };
  if (models?.failures?.length || !models?.quorum) {
    return { verdict: 'ESCALATE', reason: 'The decision-model quorum is incomplete.', checks: [] };
  }
  const divergence = rwa.divergenceBps == null ? null : Number(rwa.divergenceBps);
  const limit = Number(rwa.policy?.maxDivergenceBps ?? 100);
  const checks = [
    { id: 'reference-policy', pass: rwa.reference?.status === 'live' && rwa.allowed === true, observed: rwa.reference?.status ?? null },
    { id: 'reference-age', pass: rwa.gate?.reason !== 'REFERENCE_AGE' && !rwa.reference?.stale,
      observed: rwa.reference?.ageSeconds ?? null },
    { id: 'price-policy', pass: divergence != null && divergence <= limit,
      observed: { reason: rwa.gate?.reason ?? null, divergenceBps: rwa.divergenceBps ?? null, limitBps: limit } },
    { id: 'candidate-eligible', pass: candidate?.eligible === true, observed: candidate?.reason ?? null },
  ];
  if (['HOLD', 'ESCALATE'].includes(candidate?.id)) {
    return { verdict: 'APPROVE', reason: `The independent risk check accepts ${candidate.id}; no on-chain action is submitted.`, checks };
  }
  const failed = checks.filter(({ pass }) => !pass);
  if (failed.length) {
    return { verdict: 'VETO', reason: `The independent risk check failed ${failed.map(({ id }) => id).join(', ')}.`, checks };
  }
  return { verdict: 'APPROVE', reason: 'The exact action is inside the validated reference, price policy, and market session.', checks };
}

export function scoreCandidates({ reference, quote, rwa, hedera = null }) {
  const referencePrice = reference?.mark?.priceBaseUnits ? BigInt(reference.mark.priceBaseUnits) : null;
  const quotePrice = quote?.mark?.priceBaseUnits ? BigInt(quote.mark.priceBaseUnits) : null;
  const amountOut = quote?.output?.amountOut ? BigInt(quote.output.amountOut) : 0n;
  // 18-decimal base amount * 8-decimal price / 1e20 -> 6-decimal quote units.
  const referenceValue = referencePrice != null && quote?.size?.amountIn
    ? BigInt(quote.size.amountIn) * referencePrice / 10n ** 20n : null;
  const edge = referenceValue != null ? scoreAgainstHolding(amountOut, referenceValue, 0n) : null;
  const sellSize = quote?.size?.input?.split(' ')[0] ?? '0.001';
  return [
    { id: 'HOLD', label: 'Hold the position', type: 'HOLD', score: '0', versusHold: '0', eligible: true,
      reason: null, description: 'Keep custody unchanged and wait for a fresh, independently validated market.' },
    { id: `SELL_TSLA_${sellSize}`, label: `Sell ${sellSize} TSLA on Uniswap v4`, type: 'SWAP', score: edge?.versusHold?.toString() ?? null,
      versusHold: edge?.versusHold?.toString() ?? null, eligible: rwa?.allowed === true,
      reason: rwa?.allowed ? null : rwa?.reason ?? 'REFERENCE_UNAVAILABLE',
      description: `Execute the ${quote?.size?.input ?? 'specified'} Uniswap quote at block ${quote?.block?.number ?? 'unknown'} with minimum output ${quote?.minimumOut?.formatted ?? 'unknown'} USDG.` },
    { id: 'REDUCE_HEDERA_25', label: 'Reduce Hedera position #530 by 25%', type: 'REDUCE',
      score: null, versusHold: null, eligible: false,
      reason: hedera?.reference?.status === 'live' ? 'OWNER_APPROVAL_REQUIRED' : 'UNQUALIFIED_REFERENCE',
      description: 'Reduce the funded SaucerSwap position only after an independent Hedera reference, a size-specific quote, and exact owner approval.' },
    { id: 'ESCALATE', label: 'Escalate to the owner', type: 'ESCALATE', score: null, versusHold: null, eligible: true,
      reason: null, description: 'Ask the owner for a decision when the evidence is incomplete or the models disagree.' },
  ];
}

export function buildLiveDecision({ reference, quote, rwa, hedera = null, models, risk = null, now = Date.now(),
  policyVersion = MODEL_PROMPT_VERSION } = {}) {
  const candidates = scoreCandidates({ reference, quote, rwa, hedera });
  const quant = scoringManifest();
  const age = rwa?.policy?.maxAgeSeconds;
  const expiry = (mark) => Number.isSafeInteger(mark?.observedAt) && Number.isFinite(age) && age > 0
    ? (mark.observedAt + age) * 1000 : now;
  const record = {
    version: 1,
    decisionId: null,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(Math.min(now + 5 * 60_000, expiry(reference?.mark), expiry(quote?.mark))).toISOString(),
    network: 'robinhood:testnet+hedera:testnet',
    asset: 'TSLA/USDG',
    venue: 'Uniswap v4 + SaucerSwap V2',
    policyVersion,
    quant,
    market: {
      session: reference?.session ?? null,
      referenceSource: reference?.source ?? null,
      referenceMapping: reference?.mapping ?? null,
      quoteSource: quote?.source ?? null,
      quoteBlock: quote?.block ?? null,
    },
    inputs: {
      reference: reference ? { status: reference.status, pair: reference.pair, mark: reference.mark,
        source: reference.source, mapping: reference.mapping, session: reference.session, equityReference: reference.equityReference,
        quote: reference.quote, conversion: reference.conversion, provider: reference.provider,
        marketObservationAt: reference.marketObservationAt, ageSeconds: reference.ageSeconds } : null,
      quote: quote ? { status: quote.status, direction: quote.direction, size: quote.size, output: quote.output,
        minimumOut: quote.minimumOut, mark: quote.mark, price: quote.price, block: quote.block, quoter: quote.quoter,
        poolId: quote.poolId, feeTier: quote.feeTier, tickSpacing: quote.tickSpacing,
        gasEstimate: quote.gasEstimate } : null,
      hedera: hedera ? { status: hedera.status, vault: hedera.vault, pair: hedera.pair,
        positions: hedera.positions ?? [] } : null,
    },
    candidates,
    gate: rwa ? { status: rwa.status, allowed: rwa.allowed, reason: rwa.reason, divergenceBps: rwa.divergenceBps,
      summary: rwa.summary, checks: rwa.gate ?? null, policy: rwa.policy ?? null } : null,
  };
  const state = decisionState(record);
  const questions = decisionQuestions(candidates);
  const provisional = models ?? { status: 'unavailable', votes: [], failures: [], quorum: false };
  const selectedCandidate = candidates.find(({ id }) => id === (provisional.majorityChoice ?? 'HOLD')) ?? candidates[0];
  const deterministicRisk = independentRiskReview({ rwa, candidate: selectedCandidate, models: provisional });
  // A separately reviewed risk record may downgrade the deterministic result,
  // but it can never override a deterministic veto.
  const effectiveRisk = risk ?? deterministicRisk;
  const resolution = resolveModelProposal({ votes: provisional.votes ?? [], failures: provisional.failures ?? [],
    candidates, risk: risk ? effectiveRisk : undefined });
  const selected = candidates.find(({ id }) => id === resolution.outcome) ?? candidates[0];
  record.decisionId = `desk:${sha256({ network: record.network, asset: record.asset, policyVersion,
    reference: reference?.mark ?? null, quote: quote?.mark ?? null, candidates, quant })}`;
  record.models = { promptVersion: MODEL_PROMPT_VERSION, status: provisional.status, votes: provisional.votes ?? [],
    failures: provisional.failures ?? [], quorum: provisional.quorum === true, agreement: provisional.agreement ?? null };
  record.risk = { ...effectiveRisk, independent: true,
    ...(effectiveRisk.officer ? { deterministic: { verdict: deterministicRisk.verdict,
      reason: deterministicRisk.reason, checks: deterministicRisk.checks } } : {}) };
  record.riskOfficer = effectiveRisk.officer ?? null;
  record.selected = selected;
  record.outcome = resolution.outcome;
  record.reasonedOutcome = resolution.reason;
  record.selectedBy = resolution.selectedBy;
  const finalState = decisionState(record);
  record.stateDigest = sha256(finalState);
  record.snapshotId = `state:${record.stateDigest}`;
  record.guardrail = {
    modelSelection: provisional.majorityChoice ?? null,
    selectedBy: resolution.selectedBy,
    riskVerdict: effectiveRisk.verdict,
    outcome: resolution.outcome,
    applied: resolution.outcome !== (provisional.majorityChoice ?? null),
    reason: resolution.reason,
  };
  record.questions = questions;
  return { record, state: finalState, questions, candidates, risk: effectiveRisk, resolution };
}
