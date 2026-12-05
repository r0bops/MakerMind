import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deskActionBinding } from '../coordination.mjs';
import { executionCalldata } from '../desk-recovery.mjs';
import { assertPreparedBoundary, prepareDeskDecision } from '../desk-preparation.mjs';
import { scoringManifest } from '../scoring-fingerprint.mjs';
import { decisionAt, evidenceSnapshot, snapshotFixture } from './support/snapshot-evidence.mjs';

const { market, owner, vault, terms, coordination } = snapshotFixture;

function prepare(overrides = {}) {
  const exactTerms = terms;
  const candidate = { ...snapshotFixture.candidate, calldata: executionCalldata({ terms: exactTerms }) };
  const snapshot = evidenceSnapshot();
  return prepareDeskDecision({
    owner, vault, network: 'hedera:testnet', asset: 'saucerswap', action: 'reduction', terms: exactTerms,
    mandate: { expiry: decisionAt + 7200 }, market, snapshot, candidate, coordination,
    requestedExpiry: decisionAt + 3600, now: decisionAt, ...overrides,
  });
}

test('preparation derives one deterministic decision ID and exact v2 HCS-10 payloads', () => {
  const first = prepare();
  const second = prepare();
  assert.equal(first.decision.id, second.decision.id);
  assert.match(first.decision.id, /^desk:[a-f0-9]{64}$/);
  assert.equal(first.action, deskActionBinding(first.decision));
  assert.equal(first.decision.expiresAt, new Date(Math.min(first.decision.snapshot.expiresAt,
    terms.deadline, decisionAt + 7200, decisionAt + 3600) * 1000).toISOString());
  assert.equal(first.proposal.type, 'PROPOSAL');
  assert.equal(first.proposal.decisionId, first.decision.id);
  assert.equal(first.proposal.action, first.action);
  assert.equal(first.proposal.calldata, first.decision.candidate.calldata);
  assert.equal(first.proposal.evidenceDigest, first.decision.snapshotDigest);
  assert.equal(first.proposal.expiresAt, first.decision.expiresAt);
  const quant = scoringManifest();
  assert.equal(first.proposal.quant.sha256, quant.sha256);
  assert.equal(first.proposal.quant.commit, quant.commit);
  assert.equal(first.verdictTemplate.proposalSequence, null);
  const verdict = first.verdict(14);
  assert.equal(verdict.type, 'RISK_VERDICT');
  assert.equal(verdict.proposalSequence, 14);
  assert.equal(verdict.action, first.action);
  assert.equal(verdict.expiresAt, first.decision.expiresAt);
  assert.equal(assertPreparedBoundary({ ...first, verdictTemplate: verdict }), true);
});

test('a changed candidate, expiry, evidence or identity changes the binding', () => {
  const base = prepare();
  const changedTerms = { ...terms, liquidity: '999999' };
  const changedCandidate = { id: 'reduce-other', label: 'Reduce a different amount',
    calldata: executionCalldata({ terms: changedTerms }) };
  const changed = prepare({ terms: changedTerms, candidate: changedCandidate });
  assert.notEqual(changed.decision.id, base.decision.id);
  assert.notEqual(changed.action, base.action);
  const later = prepare({ requestedExpiry: decisionAt + 60 });
  assert.notEqual(later.decision.id, base.decision.id, 'the expiry is bound into the ID');
  assert.notEqual(later.action, base.action, 'the expiry is bound into the action reference');
  assert.throws(() => prepare({ owner: '0.0.1' }), /owner|vault|market/i);
});

test('stale or tampered snapshots cannot be prepared as executable', () => {
  const stale = evidenceSnapshot({ reference: { observedAt: decisionAt - 121 } });
  assert.throws(() => prepare({ snapshot: stale }), /snapshot|reference|current/i);
  const good = evidenceSnapshot();
  const tampered = { ...good, quote: { ...good.quote, amountOut: '1' } };
  assert.throws(() => prepare({ snapshot: tampered }), /digest/i);
});
