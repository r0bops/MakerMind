// Verified Risk Officer gate for live execution.
//
// A model output only recommends a candidate. The Analyst proposal and the
// separately keyed Risk Officer verdict must both bind to the immutable desk
// decision: the same decision ID, exact terms, candidate, expected calldata,
// Quant fingerprint, snapshot digest and expiry. A veto, missing record, stale
// approval or changed term stops execution before signing.
import { reductionFeeBudget, scoreFundedReduction } from './hedera-decision-score.mjs';
import { marketDigest, VERIFIED_MARKET } from './hedera-market.mjs';
import { deskActionBinding, readDeskCoordination } from './coordination.mjs';
import { deskExpiryMillis } from './desk-expiry.mjs';
import { sha256 } from './trail.mjs';

const ACCOUNT = /^0\.0\.\d+$/;
const same = (left, right) => String(left ?? '').toLowerCase() === String(right ?? '').toLowerCase();

export function hasPositiveReductionScore(decision, now = Date.now() / 1000) {
  const { candidate, snapshot, terms } = decision;
  const market = decision.market ?? decision.proposal?.market ?? VERIFIED_MARKET;
  if (candidate?.eligible !== true || candidate.scoreInput?.version !== 2 ||
      decision.quant?.version !== 'quant-scoring-v2') return false;
  try {
    if (snapshot?.marketDigest !== marketDigest(market)) return false;
    const feeBudget = reductionFeeBudget(market, snapshot.feeExchangeRate, now);
    if (!feeBudget) return false;
    const { input, output } = scoreFundedReduction({ liquidity: BigInt(terms.liquidity), pool: snapshot.pool,
      custody: snapshot.custody, reference: snapshot.reference, feeBudget });
    return sha256(input) === sha256(candidate.scoreInput) && output.versusHold === candidate.score &&
      BigInt(output.versusHold) > 0n;
  } catch {
    return false;
  }
}

export function expectedRiskBinding(decision) {
  return deskActionBinding(decision);
}

export function checkDeskVerdict({ decision, proposal, verdict, now = Date.now() / 1000 } = {}) {
  if (!decision?.id) throw new Error('A persisted desk decision is required');
  if (!proposal || !verdict) throw new Error('Missing HCS-10 Analyst proposal or Risk Officer verdict');
  const connection = decision.coordination;
  if (!connection || !ACCOUNT.test(connection.analyst ?? '') || !ACCOUNT.test(connection.risk ?? '') ||
      connection.analyst === connection.risk) {
    throw new Error('The decision does not name two separately registered HCS-10 agents');
  }
  if (proposal.actor !== connection.analyst || verdict.actor !== connection.risk) {
    throw new Error('The HCS-10 actor does not match the expected Analyst and Risk Officer identities');
  }
  const binding = expectedRiskBinding(decision);
  if (proposal.action !== binding || verdict.action !== binding) {
    throw new Error('The HCS-10 record does not match the exact decision action');
  }
  if (proposal.decisionId !== decision.id || verdict.decisionId !== decision.id) {
    throw new Error('The HCS-10 record names a different decision');
  }
  if (verdict.proposalSequence !== proposal.sequence) {
    throw new Error('The Risk Officer verdict does not answer this Analyst proposal');
  }
  const manifest = decision.quant ?? decision.proposal?.quant;
  const quant = manifest?.sha256;
  const evidence = decision.snapshotDigest ?? decision.snapshot?.digest;
  if (!quant || proposal.quant?.version !== manifest.version || verdict.quant?.version !== manifest.version ||
      proposal.quant?.sha256 !== quant || verdict.quant?.sha256 !== quant) {
    throw new Error('The HCS-10 records do not carry the decision Quant fingerprint');
  }
  if (!/^[a-f0-9]{40}$/.test(manifest.commit ?? '') ||
      proposal.quant?.commit !== manifest.commit || verdict.quant?.commit !== manifest.commit) {
    throw new Error('The HCS-10 records do not carry the decision Quant commit');
  }
  if (!evidence || proposal.evidenceDigest !== evidence || verdict.evidenceDigest !== evidence) {
    throw new Error('The HCS-10 records do not carry the decision evidence digest');
  }
  const candidate = decision.candidate?.id ?? decision.proposal?.candidate?.id;
  if (!candidate || (proposal.candidate?.id ?? proposal.candidate) !== candidate ||
      (verdict.candidate?.id ?? verdict.candidate) !== candidate) {
    throw new Error('The HCS-10 records do not choose the persisted candidate');
  }
  const calldata = decision.candidate?.calldata ?? decision.proposal?.calldata;
  const matchesCalldata = (message) => {
    // Earlier records carry full calldata. Their action digest already binds the nonce.
    if (message.nonce != null && String(message.nonce) !== String(decision.terms?.nonce)) return false;
    if (message.calldata != null && !same(message.calldata, calldata)) return false;
    if (message.calldataHash == null) return message.calldata != null;
    return message.nonce != null && same(message.calldataHash, sha256(calldata.toLowerCase()));
  };
  if (!calldata || !matchesCalldata(proposal) || !matchesCalldata(verdict)) {
    throw new Error('The HCS-10 records do not bind the expected execution calldata');
  }
  const expiryMillis = deskExpiryMillis(decision.expiresAt ?? decision.proposal?.expiresAt);
  if (!Number.isFinite(expiryMillis) || deskExpiryMillis(proposal.expiresAt) !== expiryMillis ||
      deskExpiryMillis(verdict.expiresAt) !== expiryMillis) {
    throw new Error('The HCS-10 records do not bind the decision expiry');
  }
  if (verdict.status !== 'APPROVE') throw new Error(`HCS-10 veto: ${verdict.reason ?? 'NO_RISK_APPROVAL'}`);
  if (manifest.version === 'quant-scoring-v2' &&
      (typeof verdict.reviewer !== 'string' || !verdict.reviewer.trim() || !/^[a-f0-9]{64}$/.test(verdict.reviewDigest ?? ''))) {
    throw new Error('The funded approval requires the Risk Officer model and review digest');
  }
  if (expiryMillis <= now * 1000) throw new Error('HCS-10 approval expired');
  if (proposal.status && proposal.status !== 'PROPOSED') throw new Error('The Analyst proposal is not executable');
  return {
    status: 'APPROVE', binding, analyst: connection.analyst, risk: connection.risk,
    proposalSequence: proposal.sequence, verdictSequence: verdict.sequence,
    reviewer: typeof verdict.reviewer === 'string' ? verdict.reviewer : null, reviewDigest: verdict.reviewDigest ?? null,
    expiresAt: expiryMillis / 1000, quant, evidenceDigest: evidence, candidate,
  };
}

export async function verifyDeskRisk(decision, { now, query, throughTimestamp } = {}) {
  const { proposal, verdict, topic, connection } = await readDeskCoordination(decision, { query, throughTimestamp });
  const checkedAt = now ?? Date.now() / 1000;
  const checked = checkDeskVerdict({ decision, proposal, verdict, now: checkedAt });
  return {
    ...checked, topic, verifiedAt: new Date(checkedAt * 1000).toISOString(),
    proposal: { sequence: proposal.sequence, actor: proposal.actor, action: proposal.action,
      decisionId: proposal.decisionId, candidate: proposal.candidate?.id ?? proposal.candidate,
      quant: proposal.quant, evidenceDigest: proposal.evidenceDigest, expiresAt: proposal.expiresAt },
    verdict: { sequence: verdict.sequence, actor: verdict.actor, action: verdict.action,
      decisionId: verdict.decisionId, proposalSequence: verdict.proposalSequence,
      status: verdict.status, reason: verdict.reason ?? null, candidate: verdict.candidate?.id ?? verdict.candidate,
      reviewer: verdict.reviewer ?? null, reviewDigest: verdict.reviewDigest ?? null,
      quant: verdict.quant, evidenceDigest: verdict.evidenceDigest, expiresAt: verdict.expiresAt },
    connection,
  };
}

export function assertStoredRisk(decision, { now = Date.now() / 1000 } = {}) {
  const risk = decision?.risk;
  if (!risk) throw new Error('No verified Risk Officer record is persisted');
  if (risk.status !== 'APPROVE') throw new Error(`Persisted risk status is ${risk.status}`);
  if (risk.verdict?.status && risk.verdict.status !== 'APPROVE') {
    throw new Error(`Persisted Risk Officer verdict is ${risk.verdict.status}`);
  }
  if (risk.binding !== expectedRiskBinding(decision)) throw new Error('Persisted risk record is bound to different terms');
  const connection = decision.coordination;
  if (!connection || risk.analyst !== connection.analyst || risk.risk !== connection.risk ||
      risk.analyst === risk.risk) {
    throw new Error('Persisted risk record does not name the separately registered Analyst and Risk Officer');
  }
  if (risk.topic && risk.topic !== connection.topic) throw new Error('Persisted risk record names a different HCS topic');
  const candidate = decision.candidate?.id ?? decision.proposal?.candidate?.id;
  if (risk.candidate !== candidate) throw new Error('Persisted risk record chose a different candidate');
  const quant = decision.quant?.sha256 ?? decision.proposal?.quant?.sha256;
  if (risk.quant !== quant) throw new Error('Persisted risk record carries a different Quant fingerprint');
  const evidence = decision.snapshotDigest ?? decision.snapshot?.digest;
  if (risk.evidenceDigest !== evidence) throw new Error('Persisted risk record carries a different evidence digest');
  if (!Number.isSafeInteger(risk.proposalSequence) || risk.proposalSequence <= 0 ||
      !Number.isSafeInteger(risk.verdictSequence) || risk.verdictSequence <= risk.proposalSequence) {
    throw new Error('Persisted risk record is not bound to a published Analyst proposal sequence');
  }
  const expiryMillis = deskExpiryMillis(risk.expiresAt);
  if (!Number.isFinite(expiryMillis) || expiryMillis <= now * 1000) throw new Error('Persisted risk approval expired');
  const decisionExpiryMillis = deskExpiryMillis(decision.expiresAt ?? decision.proposal?.expiresAt);
  if (expiryMillis !== decisionExpiryMillis) throw new Error('Persisted risk record carries a different decision expiry');
  return risk;
}

// The executor's live gate. `live` is the freshly re-read HCS-10 record from
// verifyDeskRisk(); it must agree with the persisted record and the immutable
// decision before signing or broadcast. A veto, missing record, changed
// evidence, wrong actor or expired approval stops execution.
export function assertLiveRisk({ decision, live, now = Date.now() / 1000 } = {}) {
  const stored = assertStoredRisk(decision, { now });
  if (!live) throw new Error('Missing live HCS-10 Risk Officer verdict');
  if (live.status !== 'APPROVE') throw new Error(`Live risk status is ${live.status}`);
  if (live.binding !== expectedRiskBinding(decision)) {
    throw new Error('The live HCS-10 record is bound to different evidence');
  }
  if (live.binding !== stored.binding) {
    throw new Error('The live Risk Officer record differs from the persisted record');
  }
  if (live.analyst !== stored.analyst || live.risk !== stored.risk) {
    throw new Error('The live Risk Officer record names different agent identities');
  }
  if ((live.reviewDigest ?? null) !== (stored.reviewDigest ?? null) || (live.reviewer ?? null) !== (stored.reviewer ?? null)) {
    throw new Error('The live Risk Officer model or review digest differs from the persisted approval');
  }
  if (live.candidate !== stored.candidate) throw new Error('The live Risk Officer record chose a different candidate');
  if (live.quant !== stored.quant) throw new Error('The live Risk Officer record carries a different Quant fingerprint');
  if (live.evidenceDigest !== stored.evidenceDigest) {
    throw new Error('The live Risk Officer record carries a different evidence digest');
  }
  if (live.proposalSequence !== stored.proposalSequence || live.verdictSequence !== stored.verdictSequence) {
    throw new Error('The live Risk Officer record does not answer the persisted proposal');
  }
  return live;
}
