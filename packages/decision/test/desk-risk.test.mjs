import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256 } from '../trail.mjs';
import { deskActionBinding } from '../coordination.mjs';
import { assertLiveRisk, assertStoredRisk, checkDeskVerdict, expectedRiskBinding, hasPositiveReductionScore } from '../desk-risk.mjs';

import { decisionAt, scoredFixture, snapshotFixture } from './support/snapshot-evidence.mjs';

test('the executor reproduces the stored score with the persisted market and current fee budget', () => {
  const market = { ...snapshotFixture.market, reference: { kind: 'direct', source: 'test:exact-pair', mapping: 'Synthetic pair' } };
  const { snapshot, candidate } = scoredFixture(market);
  const row = { snapshot, candidate, terms: snapshotFixture.terms, quant: { version: 'quant-scoring-v2' }, proposal: { market } };
  assert.equal(hasPositiveReductionScore(row, decisionAt), true);
  assert.equal(hasPositiveReductionScore(row, snapshot.feeExchangeRate.expiration_time), false);
  assert.equal(hasPositiveReductionScore({ ...row, candidate: { ...candidate, score: '999999999' } }, decisionAt), false);
  assert.equal(hasPositiveReductionScore({ ...row, terms: { ...row.terms, liquidity: '5' } }, decisionAt), false);
  assert.equal(hasPositiveReductionScore({ ...row, proposal: {} }, decisionAt), false);
});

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
  assert.equal(checkDeskVerdict({ decision, proposal,
    verdict: { ...verdict, reviewer: 'gemini-decision-1' }, now }).reviewer, 'gemini-decision-1');
});

test('ISO, database dates and Unix seconds bind the same decision expiry', () => {
  const date = new Date(decision.expiresAt * 1000);
  const iso = date.toISOString();
  const signedProposal = { ...proposal, expiresAt: iso };
  const signedVerdict = { ...verdict, expiresAt: iso };
  for (const expiresAt of [iso, date, String(decision.expiresAt)]) {
    const draft = { ...decision, expiresAt };
    assert.equal(deskActionBinding(draft), binding);
    assert.equal(checkDeskVerdict({ decision: draft, proposal: signedProposal, verdict: signedVerdict, now }).expiresAt,
      decision.expiresAt);
  }
  assert.throws(() => checkDeskVerdict({ decision: { ...decision, expiresAt: iso }, proposal: signedProposal,
    verdict: signedVerdict, now: decision.expiresAt }), /expired/);
  assert.throws(() => checkDeskVerdict({ decision, proposal: signedProposal, verdict: { ...signedVerdict, expiresAt: 'invalid' }, now }), /expiry/);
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

test('both HCS encodings identify the same scoring revision and exact transaction', () => {
  const compact = { ...proposal, calldata: undefined, calldataHash: sha256(decision.candidate.calldata), nonce: decision.terms.nonce };
  const check = (changedProposal, changedVerdict = verdict, draft = decision) =>
    checkDeskVerdict({ decision: draft, proposal: changedProposal, verdict: changedVerdict, now });
  assert.equal(check(compact).status, 'APPROVE');
  assert.equal(check(compact, verdict, { ...decision, quant: undefined, proposal: { quant: decision.quant } }).status, 'APPROVE');
  for (const message of [proposal, compact]) {
    assert.throws(() => check({ ...message, quant: { ...decision.quant, commit: 'f'.repeat(40) } }), /Quant commit/);
  }
  assert.throws(() => check(proposal, { ...verdict, quant: { sha256: decision.quant.sha256 } }), /Quant commit/);
  assert.throws(() => check({ ...proposal, nonce: '9' }), /calldata/);
  assert.throws(() => check({ ...compact, calldata: '0xbeef' }), /calldata/);
  assert.throws(() => check({ ...compact, nonce: undefined }), /calldata/);
});

function storedRisk(overrides = {}) {
  return {
    status: 'APPROVE', binding, expiresAt: decision.expiresAt, candidate: decision.candidate.id,
    analyst: decision.coordination.analyst, risk: decision.coordination.risk, topic: decision.coordination.topic,
    quant: decision.quant.sha256, evidenceDigest: decision.snapshotDigest,
    proposalSequence: 12, verdictSequence: 13,
    verdict: { status: 'APPROVE', actor: decision.coordination.risk },
    ...overrides,
  };
}

test('the persisted risk record must still match the live decision', () => {
  const risk = storedRisk();
  assert.equal(assertStoredRisk({ ...decision, risk }, { now }).binding, binding);
  assert.throws(() => assertStoredRisk({ ...decision, risk: storedRisk({ status: 'VETO' }) }, { now }), /VETO/);
  assert.throws(() => assertStoredRisk({ ...decision, risk: storedRisk({ expiresAt: now - 1 }) }, { now }), /expired/);
  assert.throws(() => assertStoredRisk({ ...decision, risk: storedRisk({ expiresAt: 'invalid' }) }, { now }), /expired/);
  assert.throws(() => assertStoredRisk({ ...decision, risk: storedRisk({ binding: 'other' }) }, { now }), /different terms/);
  assert.throws(() => assertStoredRisk({ ...decision, risk: storedRisk({ analyst: decision.coordination.risk }) }, { now }), /separately registered/);
  assert.throws(() => assertStoredRisk({ ...decision, risk: storedRisk({ candidate: 'other' }) }, { now }), /different candidate/);
  assert.throws(() => assertStoredRisk({ ...decision, risk: storedRisk({ quant: 'e'.repeat(64) }) }, { now }), /Quant/);
  assert.throws(() => assertStoredRisk({ ...decision, risk: storedRisk({ evidenceDigest: 'e'.repeat(64) }) }, { now }), /evidence/);
  assert.throws(() => assertStoredRisk({ ...decision, risk: storedRisk({ proposalSequence: null }) }, { now }), /published/);
  assert.throws(() => assertStoredRisk({ ...decision, risk: storedRisk({ verdictSequence: 12 }) }, { now }), /published/);
  assert.throws(() => assertStoredRisk(decision, { now }), /No verified/);
});

test('the executor live gate rejects a missing, vetoed, mismatched or expired HCS-10 record', () => {
  const persisted = storedRisk();
  const live = { ...persisted };
  assert.equal(assertLiveRisk({ decision: { ...decision, risk: persisted }, live, now }).binding, binding);
  assert.throws(() => assertLiveRisk({ decision: { ...decision, risk: persisted }, live: null, now }), /Missing live/);
  assert.throws(() => assertLiveRisk({ decision: { ...decision, risk: persisted },
    live: { ...live, status: 'VETO' }, now }), /Live risk status/);
  assert.throws(() => assertLiveRisk({ decision: { ...decision, risk: persisted },
    live: { ...live, binding: 'other' }, now }), /different evidence/);
  assert.throws(() => assertLiveRisk({ decision: { ...decision, risk: persisted },
    live: { ...live, analyst: decision.coordination.risk }, now }), /different agent identities/);
  assert.throws(() => assertLiveRisk({ decision: { ...decision, risk: persisted },
    live: { ...live, candidate: 'other' }, now }), /different candidate/);
  assert.throws(() => assertLiveRisk({ decision: { ...decision, risk: persisted },
    live: { ...live, quant: 'f'.repeat(64) }, now }), /Quant/);
  assert.throws(() => assertLiveRisk({ decision: { ...decision, risk: persisted },
    live: { ...live, evidenceDigest: 'f'.repeat(64) }, now }), /evidence/);
  assert.throws(() => assertLiveRisk({ decision: { ...decision, risk: persisted },
    live: { ...live, verdictSequence: 14 }, now }), /persisted proposal/);
  assert.throws(() => assertLiveRisk({ decision: { ...decision, risk: { ...persisted, expiresAt: now - 1 } },
    live, now }), /expired/);
});


test('the funded executor requires a signed review digest and checks it again against the stored approval', () => {
  const quant = { ...decision.quant, version: 'quant-scoring-v2' };
  const draft = { ...decision, quant };
  const signedProposal = { ...proposal, quant };
  const reviewed = { ...verdict, quant, reviewer: 'gemini-decision-1', reviewDigest: 'e'.repeat(64) };
  const verify = message => checkDeskVerdict({ decision: draft, proposal: signedProposal, verdict: message, now });
  assert.equal(verify(reviewed).reviewDigest, reviewed.reviewDigest);
  assert.throws(() => verify({ ...reviewed, reviewDigest: undefined }), /review digest/);
  assert.throws(() => verify({ ...reviewed, reviewer: '' }), /review digest/);
  const risk = storedRisk({ reviewDigest: reviewed.reviewDigest, reviewer: reviewed.reviewer });
  assert.throws(() => assertLiveRisk({ decision: { ...draft, risk }, live: { ...risk, reviewDigest: 'f'.repeat(64) }, now }), /review digest/);
});
