import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deskDecisionId } from '../desk-decisions.mjs';
import { decisionExpiry, inspectDecisionFreshness, inspectSnapshotFreshness } from '../desk-freshness.mjs';
import { scoringManifest } from '../scoring-fingerprint.mjs';
import { sha256 } from '../trail.mjs';
import { decisionAt, evidenceSnapshot, snapshotFixture } from './support/snapshot-evidence.mjs';

const { market, owner, vault, terms, coordination } = snapshotFixture;

function prepared({ requestedExpiry = decisionAt + 3600, now = decisionAt, reference = {}, quote = {} } = {}) {
  const candidate = { ...snapshotFixture.candidate, calldata: '0xdeadbeef' };
  const quant = scoringManifest();
  const base = evidenceSnapshot({ reference, quote, now });
  const expiresAt = decisionExpiry({ snapshot: base, terms, mandate: { expiry: decisionAt + 7200 }, requestedExpiry });
  const id = deskDecisionId({ owner, vault, network: 'hedera:testnet', asset: 'saucerswap', action: 'reduction',
    terms, verifiedOperator: true, marketId: market.id, candidateId: candidate.id,
    calldataHash: sha256(candidate.calldata), snapshotDigest: base.digest, quantSha: quant.sha256,
    expiresAt });
  const snapshot = { ...base, decisionId: id };
  return {
    id, owner, vault, network: 'hedera:testnet', terms, candidate, quant, coordination,
    snapshot, snapshotDigest: snapshot.digest, expiresAt: new Date(expiresAt * 1000).toISOString(),
    proposal: { expiresAt: new Date(expiresAt * 1000).toISOString(), quant },
  };
}

test('the decision expiry is the earliest snapshot, action, mandate or requested deadline', () => {
  const snapshot = evidenceSnapshot();
  assert.equal(decisionExpiry({ snapshot, terms, mandate: { expiry: decisionAt + 7200 }, requestedExpiry: decisionAt + 3600 }),
    Math.min(snapshot.expiresAt, terms.deadline, decisionAt + 7200, decisionAt + 3600));
  assert.equal(decisionExpiry({ snapshot, terms, mandate: { expiry: decisionAt + 30 }, requestedExpiry: decisionAt + 3600 }),
    decisionAt + 30, 'the mandate can end the decision earlier');
});

test('a current decision passes before approval, signing and broadcast', () => {
  const decision = prepared();
  const checked = inspectDecisionFreshness(decision, { now: decisionAt });
  assert.equal(checked.current, true);
  assert.ok(checked.expiresAt <= decision.snapshot.expiresAt);
});

test('the snapshot expires after owner approval but before broadcast', () => {
  const decision = prepared();
  const approvedAt = decisionAt + 60;
  assert.equal(inspectDecisionFreshness(decision, { now: approvedAt }).current, true);
  const broadcastAt = decision.snapshot.expiresAt + 1;
  const checked = inspectDecisionFreshness(decision, { now: broadcastAt });
  assert.equal(checked.current, false);
  assert.equal(checked.reason, 'DECISION_EXPIRED');
});

test('stale, future, divergent and mismatched evidence fails closed', () => {
  const decision = prepared();
  assert.equal(inspectSnapshotFreshness(decision.snapshot, { now: decisionAt + 121 }).reason, 'QUOTE_EXPIRED');
  const stale = inspectSnapshotFreshness(prepared({ reference: { observedAt: decisionAt - 121 } }).snapshot, { now: decisionAt });
  assert.equal(stale.reason, 'SNAPSHOT_INELIGIBLE');
  assert.equal(stale.detail, 'REFERENCE_AGE');
  const future = inspectSnapshotFreshness(prepared({ reference: { observedAt: decisionAt + 10 } }).snapshot, { now: decisionAt });
  assert.equal(future.reason, 'SNAPSHOT_INELIGIBLE');
  assert.equal(future.detail, 'REFERENCE_AGE');
  const divergent = inspectSnapshotFreshness(prepared({ reference: { priceBaseUnits: '90000000' } }).snapshot, { now: decisionAt });
  assert.equal(divergent.reason, 'SNAPSHOT_INELIGIBLE');
  assert.equal(divergent.detail, 'MARK_DIVERGENCE');
  const tampered = { ...decision.snapshot, quote: { ...decision.snapshot.quote, amountOut: '1' } };
  assert.equal(inspectSnapshotFreshness(tampered, { now: decisionAt }).reason, 'SNAPSHOT_DIGEST');
  const unbound = { ...decision.snapshot, expiresAt: decision.snapshot.expiresAt + 300 };
  assert.equal(inspectSnapshotFreshness(unbound, { now: decisionAt }).reason, 'SNAPSHOT_DIGEST');
});

test('a decision cannot outlive the snapshot it approved', () => {
  const decision = prepared();
  const later = { ...decision, expiresAt: new Date((decision.snapshot.expiresAt + 60) * 1000).toISOString() };
  assert.equal(inspectDecisionFreshness(later, { now: decisionAt }).reason, 'EXPIRY_NOT_BOUND');
  const expired = { ...decision, expiresAt: new Date((decisionAt - 1) * 1000).toISOString() };
  assert.equal(inspectDecisionFreshness(expired, { now: decisionAt }).reason, 'DECISION_EXPIRED');
});
