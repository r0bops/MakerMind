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
import { validateMarketConfig } from './hedera-market.mjs';
import { scoringManifest } from './scoring-fingerprint.mjs';
import { sha256 } from './trail.mjs';

const ACCOUNT = /^0\.0\.[1-9]\d*$/;
const HASH = /^[a-f0-9]{64}$/;
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const same = (left, right) => String(left ?? '').toLowerCase() === String(right ?? '').toLowerCase();

export function prepareDeskDecision({
  owner, vault, network = 'hedera:testnet', asset, action = 'reduction', terms, mandate,
  market, snapshot, candidate, coordination, requestedExpiry,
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
  assert(candidate?.id && typeof candidate.calldata === 'string' && /^0x[\da-f]+$/i.test(candidate.calldata),
    'A scored candidate and exact calldata are required');
  assert(same(candidate.calldata, executionCalldata({ terms })), 'The candidate calldata does not match the exact reduction terms');
  assert(coordination?.topic && coordination?.analyst && coordination?.risk,
    'The separately keyed HCS-10 connection is required');

  const expiresAt = deskExpiryIso(decisionExpiry({ snapshot, terms, mandate, requestedExpiry: requestedExpiry ?? terms.deadline }));
  assert(expiresAt, 'The decision expiry must be bounded by the snapshot, action and mandate');
  const quant = scoringManifest();
  const id = deskDecisionId({ owner, vault, network, asset, action, terms, verifiedOperator: true,
    marketId: market.id, candidateId: candidate.id, calldataHash: sha256(candidate.calldata.toLowerCase()),
    snapshotDigest: snapshot.digest, quantSha: quant.sha256, expiresAt });
  const boundSnapshot = { ...snapshot, decisionId: id };
  assert(verifySnapshotDigest(boundSnapshot), 'The bound snapshot digest does not reproduce');
  const decision = {
    id, owner, vault, network, asset, action, terms, candidate, quant,
    snapshotDigest: snapshot.digest, snapshot: boundSnapshot, expiresAt, coordination,
    proposal: { expiresAt, quant, candidate, calldata: candidate.calldata, summary: candidate.label ?? null },
  };
  const fresh = inspectDecisionFreshness(decision, { now });
  assert(fresh.current, `The prepared decision is not current: ${fresh.reason}: ${fresh.detail}`);
  const actionBinding = deskActionBinding(decision);
  const proposal = {
    type: 'PROPOSAL', decisionId: id, action: actionBinding, status: 'PROPOSED',
    candidate: candidate.id, calldata: candidate.calldata, nonce: String(terms.nonce),
    quant: { version: quant.version, sha256: quant.sha256, commit: quant.commit },
    evidenceDigest: snapshot.digest, expiresAt,
  };
  const verdictPayload = (proposalSequence, { status = 'APPROVE', reason = 'WITHIN_MANDATE' } = {}) => ({
    type: 'RISK_VERDICT', decisionId: id, action: actionBinding, proposalSequence,
    status, reason, candidate: candidate.id, calldata: candidate.calldata, nonce: String(terms.nonce),
    quant: { version: quant.version, sha256: quant.sha256, commit: quant.commit },
    evidenceDigest: snapshot.digest, expiresAt,
  });
  const verdict = (proposalSequence, options) => {
    assert(Number.isSafeInteger(proposalSequence) && proposalSequence > 0, 'A published proposal sequence is required');
    return verdictPayload(proposalSequence, options);
  };
  const verdictTemplate = verdictPayload(null, { status: 'APPROVE', reason: 'WITHIN_MANDATE' });
  return { decision, proposal, verdict, verdictTemplate, action: actionBinding };
}

export function assertPreparedBoundary(prepared, { now = Math.floor(Date.now() / 1000) } = {}) {
  assert(prepared?.decision?.id, 'A prepared decision is required');
  assert(same(prepared.action, deskActionBinding(prepared.decision)), 'The prepared action binding changed');
  const fresh = inspectDecisionFreshness(prepared.decision, { now });
  assert(fresh.current, `The prepared decision is not current: ${fresh.reason}: ${fresh.detail}`);
  const messages = [prepared.proposal, prepared.verdictTemplate ?? (typeof prepared.verdict === 'object' ? prepared.verdict : null)].filter(Boolean);
  assert(messages.length > 0, 'A prepared proposal or verdict payload is required');
  for (const message of messages) {
    assert(message?.decisionId === prepared.decision.id, 'The payload names a different decision');
    assert(message?.action === prepared.action, 'The payload is bound to a different action');
    assert(message?.expiresAt === prepared.decision.expiresAt, 'The payload expiry differs from the decision');
    assert(String(message?.nonce) === String(prepared.decision.terms.nonce), 'The payload nonce differs from the decision');
    assert(message?.quant?.sha256 === prepared.decision.quant.sha256 &&
      message?.quant?.commit === prepared.decision.quant.commit, 'The payload Quant fingerprint differs');
    assert(message?.evidenceDigest === prepared.decision.snapshotDigest, 'The payload evidence digest differs');
    assert(same(message?.calldata, prepared.decision.candidate.calldata), 'The payload calldata differs');
  }
  return true;
}
