// Reproducible preparation of one live desk decision before publication.
//
// The Analyst and Risk Officer need the same immutable decision ID, action
// binding, candidate, calldata, Quant fingerprint, evidence digest and expiry.
// This module derives those values without signing or writing anything. The
// publication step sends the returned v2 HCS-10 payloads from the separately
// registered agent identities; the executor later re-reads them.
import { deskActionBinding } from './coordination.mjs';
import { verifySnapshotDigest } from './decision-snapshot.mjs';
import { deskDecisionId } from './desk-decisions.mjs';
import { executionCalldata } from './desk-recovery.mjs';
import { deskExpiryIso } from './desk-expiry.mjs';
import { decisionExpiry, inspectDecisionFreshness } from './desk-freshness.mjs';
import { marketDigest, validateMarketConfig } from './hedera-market.mjs';
import { scoringManifest } from './scoring-fingerprint.mjs';
import { canonical, sha256 } from './trail.mjs';

const ACCOUNT = /^0\.0\.[1-9]\d*$/;
const HASH = /^[a-f0-9]{64}$/;
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const same = (left, right) => String(left ?? '').toLowerCase() === String(right ?? '').toLowerCase();

export function prepareDeskDecision({
  owner, vault, network = 'hedera:testnet', asset, action = 'reduction', terms, mandate, authorization,
  market, snapshot, candidate, candidates = null, coordination, requestedExpiry,
  now = Math.floor(Date.now() / 1000),
} = {}) {
  assert(ACCOUNT.test(owner ?? ''), 'A verified Hedera owner account is required');
  assert(ACCOUNT.test(vault ?? ''), 'A verified Hedera vault account is required');
  assert(network === 'hedera:testnet', 'The live desk only prepares Hedera testnet decisions');
  assert(action === 'reduction', 'The live desk only prepares exact reductions');
  assert(terms && typeof terms === 'object', 'The exact reduction terms are required');
  assert(/^\d+$/.test(terms.serial ?? '') && /^\d+$/.test(terms.liquidity ?? '') &&
    /^\d+$/.test(terms.amount0Min ?? '') && /^\d+$/.test(terms.amount1Min ?? '') &&
    /^\d+$/.test(terms.nonce ?? ''), 'The exact serial, liquidity, minima and nonce are required');
  assert(Number.isSafeInteger(Number(terms.deadline)) && Number(terms.deadline) > 0, 'The exact action deadline is required');
  assert(market?.id, 'The verified market is required');
  validateMarketConfig(market);
  assert(snapshot && HASH.test(snapshot.digest ?? ''), 'A block-pinned snapshot with a digest is required');
  assert(verifySnapshotDigest(snapshot), 'The snapshot digest does not reproduce');
  assert(snapshot.owner === owner, 'The snapshot owner differs from the prepared owner');
  assert(snapshot.vault === vault, 'The snapshot vault differs from the prepared vault');
  assert(snapshot.network === network, 'The snapshot network differs from the prepared network');
  assert(snapshot.marketId === market.id, 'The snapshot market differs from the prepared market');
  assert(snapshot.marketDigest === marketDigest(market), 'The snapshot configuration differs from the prepared market');
  assert(snapshot.reference?.source === market.reference.source && snapshot.reference?.kind === market.reference.kind,
    'The snapshot reference differs from the prepared market');
  assert(String(terms.serial) === String(snapshot.custody?.serial), 'The reduction must use the snapshotted position serial');
  assert(typeof candidate?.id === 'string' && candidate.id.length > 0, 'A scored candidate is required');
  assert(coordination?.topic && coordination?.analyst && coordination?.risk,
    'The separately keyed HCS-10 connection is required');

  const deadline = decisionExpiry({ snapshot, terms, mandate, requestedExpiry: requestedExpiry ?? terms.deadline });
  const rawTerms = terms;
  terms = { serial: String(rawTerms.serial), liquidity: String(rawTerms.liquidity), amount0Min: String(rawTerms.amount0Min),
    amount1Min: String(rawTerms.amount1Min), nonce: String(rawTerms.nonce), deadline, ...(rawTerms.mandateExpiry != null ? { mandateExpiry: rawTerms.mandateExpiry } : {}) };
  const calldata = executionCalldata({ terms, proposal: { authorization } });
  assert(candidate.calldata == null || same(candidate.calldata, calldata) ||
    same(candidate.calldata, executionCalldata({ terms: rawTerms, proposal: { authorization } })), 'The candidate calldata does not match the reduction terms');
  candidate = { ...candidate, calldata };
  const calldataHash = sha256(calldata);
  const expiresAt = deskExpiryIso(deadline);
  assert(expiresAt, 'The decision expiry must be bounded by the snapshot, action and mandate');
  const quant = scoringManifest(candidate?.scoreInput?.version === 2 ? 'quant-scoring-v2' : 'quant-scoring-v1');
  const id = deskDecisionId({ owner, vault, network, asset, action, terms, verifiedOperator: true,
    marketId: market.id, candidateId: candidate.id, calldataHash,
    snapshotDigest: snapshot.digest, quantSha: quant.sha256, expiresAt, coordination });
  const boundSnapshot = { ...snapshot, decisionId: id };
  assert(verifySnapshotDigest(boundSnapshot), 'The bound snapshot digest does not reproduce');
  const quantMenu = (Array.isArray(candidates) && candidates.length ? candidates : [candidate])
    .map((item) => ({ id: item.id, label: item.label ?? null, score: item.score ?? null,
      versusHold: item.versusHold ?? null, eligible: item.eligible ?? null, reason: item.reason ?? null,
      description: item.description ?? null }));
  const decision = {
    id, owner, vault, network, asset, action, terms, candidate, quant, market,
    snapshotDigest: snapshot.digest, snapshot: boundSnapshot, expiresAt, coordination,
    candidates: quantMenu,
    proposal: { ...(authorization ? { authorization } : {}), expiresAt, quant, candidate, calldata: candidate.calldata, summary: candidate.label ?? null },
  };
  const fresh = inspectDecisionFreshness(decision, { now });
  assert(fresh.current, `The prepared decision is not current: ${fresh.reason}: ${fresh.detail}`);
  const actionBinding = deskActionBinding(decision);
  const proposal = deskProposalPayload(decision);
  const verdict = (proposalSequence, options) => deskVerdictPayload(decision, proposalSequence, options);
  const verdictTemplate = deskVerdictPayload(decision, null, { status: null, reason: null });
  return { decision, proposal, verdict, verdictTemplate, action: actionBinding };
}

// One canonical Analyst payload from the immutable decision. The published
// message carries the calldata hash rather than the calldata so the bounded
// HCS-10 envelope stays below 1024 bytes.
export function deskProposalPayload(decision) {
  const binding = deskActionBinding(decision);
  return {
    type: 'PROPOSAL', decisionId: decision.id, action: binding, status: 'PROPOSED',
    ...(decision.paidSignal ? { payment: decision.paidSignal.transaction } : {}),
    candidate: decision.candidate.id, calldataHash: sha256(decision.candidate.calldata.toLowerCase()),
    nonce: decision.terms.nonce,
    quant: { version: decision.quant.version, sha256: decision.quant.sha256, commit: decision.quant.commit },
    evidenceDigest: decision.snapshotDigest, expiresAt: decision.expiresAt,
  };
}

// One canonical Risk Officer payload. The reviewer cannot invent a decision
// ID, action binding, calldata hash, Quant fingerprint, evidence digest or
// expiry: every value comes from the immutable prepared decision.
export function deskVerdictPayload(decision, proposalSequence, { status, reason } = {}) {
  if (proposalSequence != null) {
    assert(Number.isSafeInteger(proposalSequence) && proposalSequence > 0, 'A published proposal sequence is required');
  }
  if (status != null || reason != null || proposalSequence != null) {
    assert(['APPROVE', 'VETO', 'ESCALATE'].includes(status) && typeof reason === 'string' && reason.trim(),
      'An explicit Risk Officer status and reason are required');
  }
  return {
    type: 'RISK_VERDICT', decisionId: decision.id, action: deskActionBinding(decision), proposalSequence,
    status, reason, candidate: decision.candidate.id,
    calldataHash: sha256(decision.candidate.calldata.toLowerCase()), nonce: decision.terms.nonce,
    quant: { version: decision.quant.version, sha256: decision.quant.sha256, commit: decision.quant.commit },
    evidenceDigest: decision.snapshotDigest, expiresAt: decision.expiresAt,
  };
}

export function assertPreparedBoundary(prepared, { now = Math.floor(Date.now() / 1000) } = {}) {
  assert(prepared?.decision?.id, 'A prepared decision is required');
  assert(same(prepared.action, deskActionBinding(prepared.decision)), 'The prepared action binding changed');
  const fresh = inspectDecisionFreshness(prepared.decision, { now });
  assert(fresh.current, `The prepared decision is not current: ${fresh.reason}: ${fresh.detail}`);
  const messages = [prepared.proposal,
    typeof prepared.verdict === 'object' ? prepared.verdict : null,
    prepared.verdictTemplate].filter(Boolean);
  assert(messages.length > 0, 'A prepared proposal or verdict payload is required');
  for (const message of messages) {
    if (message.type === 'PROPOSAL') assert(message.payment === prepared.decision.paidSignal?.transaction, 'The proposal payment differs from the decision');
    if (prepared.decision.paidSignal) {
      assert(now < prepared.decision.paidSignal.expiresAt, 'The paid window expired');
      assert(message.status !== 'APPROVE', 'A paid mapped benchmark cannot authorize execution');
    }
    assert(message?.decisionId === prepared.decision.id, 'The payload names a different decision');
    assert(message?.action === prepared.action, 'The payload is bound to a different action');
    assert(message?.expiresAt === prepared.decision.expiresAt, 'The payload expiry differs from the decision');
    assert(String(message?.nonce) === String(prepared.decision.terms.nonce), 'The payload nonce differs from the decision');
    assert(message?.quant?.version === prepared.decision.quant.version && message?.quant?.sha256 === prepared.decision.quant.sha256 &&
      message?.quant?.commit === prepared.decision.quant.commit, 'The payload Quant fingerprint differs');
    assert(message?.evidenceDigest === prepared.decision.snapshotDigest, 'The payload evidence digest differs');
    assert(message?.candidate === prepared.decision.candidate.id, 'The payload names a different candidate');
    assert(same(message?.calldataHash, sha256(prepared.decision.candidate.calldata.toLowerCase())), 'The payload calldata hash differs');
  }
  return true;
}

export function deskMessageMatches(record, expected) {
  if (!record || !expected) return false;
  const { actor, sequence, ...payload } = record;
  return canonical(payload) === canonical(expected);
}

const hcsEnvelope = (payload, operatorId) =>
  canonical({ p: 'hcs-10', op: 'message', operator_id: operatorId, data: canonical(payload) });

export function reviewedDeskVerdict(decision, sequence, review) {
  const payload = deskVerdictPayload(decision, sequence, review);
  payload.reviewer = review.model.model;
  if (review.status === 'APPROVE') payload.reviewDigest = sha256(JSON.parse(JSON.stringify(review)));
  const operator = `${decision.coordination.riskInbound}@${decision.coordination.risk}`;
  if (Buffer.byteLength(hcsEnvelope(payload, operator)) > 1024) {
    payload.reason = /^[A-Z][A-Z0-9_]{0,63}(?=[;:]|$)/.exec(review.reason)?.[0] ?? `RISK_${review.status}`;
    payload.reviewDigest = sha256(JSON.parse(JSON.stringify(review)));
  }
  serializeDeskHcsMessage(payload, operator);
  return payload;
}

export function serializeDeskHcsMessage(payload, operatorId) {
  const message = hcsEnvelope(payload, operatorId);
  assert(Buffer.byteLength(message) <= 1024, 'The desk HCS-10 message exceeds 1024 bytes');
  return message;
}
