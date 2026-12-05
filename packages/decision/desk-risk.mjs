// Verified Risk Officer gate for live execution.
//
// A model output only recommends a candidate. The Analyst proposal and the
// separately keyed Risk Officer verdict must both bind to the immutable desk
// decision: the same decision ID, exact terms, candidate, expected calldata,
// Quant fingerprint, snapshot digest and expiry. A veto, missing record, stale
// approval or changed term stops execution before signing.
import { deskActionBinding, readDeskCoordination } from './coordination.mjs';
import { deskExpiryMillis } from './desk-expiry.mjs';

const ACCOUNT = /^0\.0\.\d+$/;
const same = (left, right) => String(left ?? '').toLowerCase() === String(right ?? '').toLowerCase();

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
  const quant = decision.quant?.sha256 ?? decision.proposal?.quant?.sha256;
  const evidence = decision.snapshotDigest ?? decision.snapshot?.digest;
  if (!quant || proposal.quant?.sha256 !== quant || verdict.quant?.sha256 !== quant) {
    throw new Error('The HCS-10 records do not carry the decision Quant fingerprint');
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
  if (!calldata || !same(proposal.calldata, calldata) || !same(verdict.calldata, calldata)) {
    throw new Error('The HCS-10 records do not bind the expected execution calldata');
  }
  const expiryMillis = deskExpiryMillis(decision.expiresAt ?? decision.proposal?.expiresAt);
  if (!Number.isFinite(expiryMillis) || deskExpiryMillis(proposal.expiresAt) !== expiryMillis ||
      deskExpiryMillis(verdict.expiresAt) !== expiryMillis) {
    throw new Error('The HCS-10 records do not bind the decision expiry');
  }
  if (verdict.status !== 'APPROVE') throw new Error(`HCS-10 veto: ${verdict.reason ?? 'NO_RISK_APPROVAL'}`);
  if (expiryMillis <= now * 1000) throw new Error('HCS-10 approval expired');
  if (proposal.status && proposal.status !== 'PROPOSED') throw new Error('The Analyst proposal is not executable');
  return {
    status: 'APPROVE', binding, analyst: connection.analyst, risk: connection.risk,
    proposalSequence: proposal.sequence, verdictSequence: verdict.sequence,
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
      quant: verdict.quant, evidenceDigest: verdict.evidenceDigest, expiresAt: verdict.expiresAt },
    connection,
  };
}

export function assertStoredRisk(decision, { now = Date.now() / 1000 } = {}) {
  const risk = decision?.risk;
  if (!risk) throw new Error('No verified Risk Officer record is persisted');
  if (risk.status !== 'APPROVE') throw new Error(`Persisted risk status is ${risk.status}`);
  if (risk.binding !== expectedRiskBinding(decision)) throw new Error('Persisted risk record is bound to different terms');
  const expiryMillis = deskExpiryMillis(risk.expiresAt);
  if (!Number.isFinite(expiryMillis) || expiryMillis <= now * 1000) throw new Error('Persisted risk approval expired');
  return risk;
}
