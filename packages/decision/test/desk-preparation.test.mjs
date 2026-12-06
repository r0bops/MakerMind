import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STANDING_REDUCTION } from '../desk-mandate.mjs';
import { deskActionBinding, readAgentMessage } from '../coordination.mjs';
import { executionCalldata } from '../desk-recovery.mjs';
import { assertPreparedBoundary, prepareDeskDecision, serializeDeskHcsMessage } from '../desk-preparation.mjs';
import { checkDeskVerdict } from '../desk-risk.mjs';
import { scoringManifest } from '../scoring-fingerprint.mjs';
import { sha256 } from '../trail.mjs';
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
  assert.equal(first.proposal.calldataHash, sha256(first.decision.candidate.calldata));
  assert.equal(first.decision.terms.deadline, Date.parse(first.decision.expiresAt) / 1000);
  assert.equal(prepare({ terms: first.decision.terms, candidate: first.decision.candidate }).decision.id, first.decision.id);
  assert.equal(first.decision.candidate.calldata, executionCalldata(first.decision));
  assert.equal(first.proposal.evidenceDigest, first.decision.snapshotDigest);
  assert.equal(first.proposal.expiresAt, first.decision.expiresAt);
  const quant = scoringManifest();
  assert.equal(first.proposal.quant.sha256, quant.sha256);
  assert.equal(first.proposal.quant.commit, quant.commit);
  assert.equal(first.verdictTemplate.proposalSequence, null);
  assert.throws(() => first.verdict(14), /explicit Risk Officer status/);
  const verdict = first.verdict(14, { status: 'APPROVE', reason: 'WITHIN_MANDATE' });
  assert.equal(verdict.type, 'RISK_VERDICT');
  assert.equal(verdict.proposalSequence, 14);
  assert.equal(verdict.action, first.action);
  assert.equal(verdict.expiresAt, first.decision.expiresAt);
  assert.equal(assertPreparedBoundary({ ...first, verdictTemplate: verdict }), true);
});

test('the exact prepared proposal and verdict fit the HCS envelope and verify after decoding', () => {
  const prepared = prepare();
  const payload = prepared.verdict(14, { status: 'APPROVE', reason: 'WITHIN_MANDATE' });
  const decode = (message, role, sequence) => {
    const serialized = serializeDeskHcsMessage(message, `${coordination[`${role}Inbound`]}@${coordination[role]}`);
    assert.ok(Buffer.byteLength(serialized) <= 1024);
    const data = readAgentMessage({ message: Buffer.from(serialized).toString('base64'),
      payer_account_id: coordination[role] }, coordination);
    return { ...data, sequence, actor: coordination[role] };
  };
  const proposal = decode(prepared.proposal, 'analyst', 14);
  const verdict = decode(payload, 'risk', 15);
  const checked = checkDeskVerdict({ decision: prepared.decision, proposal, verdict, now: decisionAt });
  assert.equal(checked.status, 'APPROVE');
  assert.throws(() => checkDeskVerdict({ decision: prepared.decision, proposal,
    verdict: { ...verdict, calldataHash: 'a'.repeat(64) }, now: decisionAt }), /calldata/);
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

test('the snapshot must bind the selected market configuration and named reference', () => {
  const otherPolicy = { ...market, quoteSizeBaseUnits: '500001' };
  assert.throws(() => prepare({ market: otherPolicy }), /configuration differs/);
  for (const reference of [{ source: 'other:feed' }, { kind: 'provider-feed' }]) {
    const observed = evidenceSnapshot({ reference });
    assert.equal(observed.eligible, false);
    assert.equal(observed.reason, 'REFERENCE_MISMATCH');
  }
  for (const kind of ['unrecognized', 'direct']) {
    assert.throws(() => prepare({ market: { ...market, reference: { ...market.reference, kind } } }),
      /Unknown market reference kind|mapped benchmark/);
  }
});

test('a dedicated desk decision binds its registered topic and signers', () => {
  const dedicated = { ...coordination, dedicated: true };
  const first = prepare({ coordination: dedicated });
  const second = prepare({ coordination: { ...dedicated, topic: '0.0.555' } });
  assert.notEqual(first.decision.id, second.decision.id);
  assert.notEqual(first.action, second.action);
  assert.notEqual(first.decision.id, prepare().decision.id);
});


test('operator CLI preserves standing mandate calldata and the alternatives seen by Risk', t => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-plan-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const planPath = join(dir, 'plan.json');
  const candidate = { ...snapshotFixture.candidate, calldata: executionCalldata({ terms, proposal: { authorization: STANDING_REDUCTION } }) };
  const candidates = [candidate, { id: 'hold', label: 'Hold position' }];
  const plan = { owner, vault, market, terms, coordination, asset: 'saucerswap', snapshot: evidenceSnapshot(),
    candidate, candidates, authorization: STANDING_REDUCTION, expiresAt: decisionAt + 3600 };
  writeFileSync(planPath, JSON.stringify(plan));
  const script = fileURLToPath(new URL('../prepare-desk-decision.mjs', import.meta.url));
  const output = JSON.parse(execFileSync(process.execPath, [script, planPath], { encoding: 'utf8' }));
  const expected = prepareDeskDecision({ ...plan, requestedExpiry: plan.expiresAt });
  assert.equal(output.decision.id, expected.decision.id);
  assert.equal(output.decision.proposal.authorization, STANDING_REDUCTION);
  assert.deepEqual(output.decision.candidates, expected.decision.candidates);
  assert.deepEqual(output.proposal, expected.proposal);
});
