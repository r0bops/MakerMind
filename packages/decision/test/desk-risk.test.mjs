import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deskActionBinding } from '../coordination.mjs';
import { assertStoredRisk, checkDeskVerdict, expectedRiskBinding } from '../desk-risk.mjs';

const now = 1_800_000_000;
const decision = {
  id: `desk:${'a'.repeat(64)}`, owner: '0.0.11720073', vault: '0.0.11721194', network: 'hedera:testnet',
  terms: { serial: '530', liquidity: '1000000', amount0Min: '1', amount1Min: '1', nonce: '8', deadline: now + 180 },
  candidate: { id: 'reduce-50bps', calldata: '0xdeadbeef' },
  quant: { sha256: 'b'.repeat(64), commit: 'c'.repeat(40) },
  snapshotDigest: 'd'.repeat(64), expiresAt: now + 180,
  coordination: { analyst: '0.0.11720934', risk: '0.0.11720937', topic: '0.0.11720942' },
  proposal: { expiresAt: now + 180 },
};
const binding = deskActionBinding(decision);
const proposal = {
  type: 'PROPOSAL', decisionId: decision.id, action: binding, actor: decision.coordination.analyst,
  sequence: 12, status: 'PROPOSED', candidate: decision.candidate.id, calldata: decision.candidate.calldata,
  quant: decision.quant, evidenceDigest: decision.snapshotDigest, expiresAt: decision.expiresAt,
};
const verdict = {
  type: 'RISK_VERDICT', decisionId: decision.id, action: binding, actor: decision.coordination.risk,
  sequence: 13, proposalSequence: 12, status: 'APPROVE', reason: 'WITHIN_MANDATE',
  candidate: decision.candidate.id, calldata: decision.candidate.calldata,
  quant: decision.quant, evidenceDigest: decision.snapshotDigest, expiresAt: decision.expiresAt,
};

test('a current affirmative Risk Officer verdict binds the exact decision action', () => {
  const checked = checkDeskVerdict({ decision, proposal, verdict, now });
  assert.equal(checked.status, 'APPROVE');
  assert.equal(checked.binding, expectedRiskBinding(decision));
  assert.equal(checked.candidate, 'reduce-50bps');
  assert.equal(checked.proposalSequence, 12);
  assert.equal(checked.verdictSequence, 13);
});

test('a veto, expiry, missing record or wrong signer stops execution', () => {
  assert.throws(() => checkDeskVerdict({ decision, proposal, verdict: { ...verdict, status: 'VETO', reason: 'MANDATE_SIZE_LIMIT' }, now }), /veto: MANDATE_SIZE_LIMIT/);
  assert.throws(() => checkDeskVerdict({ decision, proposal, verdict, now: decision.expiresAt + 1 }), /expired/);
  assert.throws(() => checkDeskVerdict({ decision, proposal, verdict: undefined, now }), /Missing/);
  assert.throws(() => checkDeskVerdict({ decision, proposal: { ...proposal, actor: decision.coordination.risk }, verdict, now }), /actor/);
  assert.throws(() => checkDeskVerdict({ decision, proposal, verdict: { ...verdict, proposalSequence: 1 }, now }), /does not answer/);
});

test('changed terms, evidence, candidate, calldata or score fingerprint cannot reuse the verdict', () => {
  const changedTerms = { ...decision, terms: { ...decision.terms, liquidity: '999999' } };
  assert.throws(() => checkDeskVerdict({ decision: changedTerms, proposal, verdict, now }), /exact decision action/);
  assert.throws(() => checkDeskVerdict({ decision, proposal: { ...proposal, evidenceDigest: 'e'.repeat(64) }, verdict, now }), /evidence digest/);
  assert.throws(() => checkDeskVerdict({ decision, proposal, verdict: { ...verdict, quant: { sha256: 'f'.repeat(64) } }, now }), /Quant fingerprint/);
  assert.throws(() => checkDeskVerdict({ decision, proposal: { ...proposal, candidate: 'other' }, verdict, now }), /persisted candidate/);
  assert.throws(() => checkDeskVerdict({ decision, proposal: { ...proposal, calldata: '0xbeef' }, verdict, now }), /calldata/);
  assert.throws(() => checkDeskVerdict({ decision, proposal: { ...proposal, expiresAt: now + 999 }, verdict, now }), /expiry/);
});

test('the persisted risk record must still match the live decision', () => {
  const risk = { status: 'APPROVE', binding, expiresAt: decision.expiresAt, candidate: decision.candidate.id };
  assert.equal(assertStoredRisk({ ...decision, risk }, { now }).binding, binding);
  assert.throws(() => assertStoredRisk({ ...decision, risk: { ...risk, status: 'VETO' } }, { now }), /VETO/);
  assert.throws(() => assertStoredRisk({ ...decision, risk: { ...risk, expiresAt: now - 1 } }, { now }), /expired/);
  assert.throws(() => assertStoredRisk({ ...decision, risk: { ...risk, binding: 'other' } }, { now }), /different terms/);
  assert.throws(() => assertStoredRisk(decision, { now }), /No verified/);
});
