import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AccountId, Client, ContractExecuteTransaction, PrivateKey, TransactionId } from '@hiero-ledger/sdk';
import { Pool } from 'pg';
import { deskActionBinding } from '../coordination.mjs';
import { attachDeskSnapshot, claimDeskSubmission, createDeskDecision, deskDecisionId,
  prepareDeskDecisionStorage, readDeskDecision, recordDeskRisk, recordDeskSubmission, approveDeskDecision } from '../desk-decisions.mjs';
import { decisionExpiry } from '../desk-freshness.mjs';
import { executionCalldata } from '../desk-recovery.mjs';
import { assertStoredRisk, checkDeskVerdict } from '../desk-risk.mjs';
import { scoringManifest } from '../scoring-fingerprint.mjs';
import { sha256 } from '../trail.mjs';
import { decisionAt, evidenceSnapshot, snapshotFixture } from './support/snapshot-evidence.mjs';

const connectionString = process.env.MAKERMIND_TEST_DATABASE_URL;
assert.ok(connectionString, 'Set MAKERMIND_TEST_DATABASE_URL to a disposable PostgreSQL database');
const scoreInput = JSON.parse(readFileSync(new URL('../fixtures/quant-scoring.json', import.meta.url), 'utf8')).input;
const { market, owner, vault, terms, coordination } = snapshotFixture;
const requestedExpiry = new Date((decisionAt + 3600) * 1000).toISOString();
const mandate = { active: true, owner, vault, network: 'hedera:testnet', autoReduce: true,
  maxReductionBps: 6000, positionLiquidity: '5000000000', expiry: decisionAt + 7200 };

function uniqueTerms() {
  return { ...terms, nonce: String(1_000_000 + Math.floor(Math.random() * 1_000_000_000)) };
}

function expiryFor(base, exactTerms) {
  return new Date(decisionExpiry({ snapshot: base, terms: exactTerms, mandate, requestedExpiry }) * 1000).toISOString();
}

function bindSnapshot(base, exactTerms) {
  const candidate = { ...snapshotFixture.candidate, calldata: executionCalldata({ terms: exactTerms }) };
  const quant = scoringManifest();
  const expiresAt = expiryFor(base, exactTerms);
  const id = deskDecisionId({ owner, vault, network: 'hedera:testnet', asset: 'saucerswap', action: 'reduction',
    terms: exactTerms, verifiedOperator: true, marketId: market.id, candidateId: candidate.id,
    calldataHash: sha256(candidate.calldata.toLowerCase()), snapshotDigest: base.digest,
    quantSha: quant.sha256, expiresAt });
  return { id, candidate, quant, expiresAt, snapshot: { ...base, decisionId: id } };
}

function inputFor({ snapshot, candidate, exactTerms, expiresAt }) {
  return {
    owner, vault, network: 'hedera:testnet', asset: 'saucerswap', action: 'reduction', terms: exactTerms,
    expiresAt, scoreInput, market, snapshot, candidate, coordination, mandate,
  };
}

async function signedSubmission({ owner: decisionOwner, id, account }) {
  const client = Client.forTestnet();
  try {
    const tx = new ContractExecuteTransaction().setContractId(vault)
      .setTransactionId(TransactionId.generate(AccountId.fromString(account)))
      .setNodeAccountIds([AccountId.fromString('0.0.3')])
      .setGas(500000).setFunctionParameters(Uint8Array.of(1, 2, 3, 4)).freezeWith(client);
    await tx.sign(PrivateKey.generateECDSA());
    return { owner: decisionOwner, id, transactionId: tx.transactionId.toString(),
      signedBytes: Buffer.from(tx.toBytes()).toString('base64') };
  } finally {
    client.close();
  }
}

test('two workers claim and journal one authorization into at most one chain action', async () => {
  const pool = new Pool({ connectionString });
  const second = new Pool({ connectionString });
  try {
    await prepareDeskDecisionStorage(pool);
    const exactTerms = uniqueTerms();
    const { id, snapshot, candidate, expiresAt } = bindSnapshot(evidenceSnapshot(), exactTerms);
    await assert.rejects(createDeskDecision(pool, inputFor({ snapshot: null, candidate, exactTerms, expiresAt }), { verifiedOperator: true }),
      /verified market and block-pinned snapshot/);
    const decision = await createDeskDecision(pool, inputFor({ snapshot, candidate, exactTerms, expiresAt }), { verifiedOperator: true });
    await approveDeskDecision(pool, { owner, id, termsHash: decision.termsHash,
      approval: { transactionId: '0.0.1@3.3', verified: true } });
    const claimed = await Promise.all([
      claimDeskSubmission(pool, { owner, id, termsHash: decision.termsHash }),
      claimDeskSubmission(second, { owner, id, termsHash: decision.termsHash }),
    ]);
    assert.deepEqual(claimed.map(({ status }) => status), ['submitting', 'submitting']);
    const [firstTx, secondTx] = await Promise.all([signedSubmission({ owner, id, account: '0.0.123' }),
      signedSubmission({ owner, id, account: '0.0.124' })]);
    const journaled = await Promise.allSettled([recordDeskSubmission(pool, firstTx), recordDeskSubmission(second, secondTx)]);
    assert.equal(journaled.filter(({ status }) => status === 'fulfilled').length, 1);
    assert.equal(journaled.filter(({ status }) => status === 'rejected').length, 1);
    const saved = await readDeskDecision(pool, { owner, id });
    assert.ok([firstTx.transactionId, secondTx.transactionId].includes(saved.submission.transactionId));
  } finally {
    await pool.end();
    await second.end();
  }
});

test('a block-pinned snapshot is persisted once under the decision ID and a failed gate vetoes the proposal', async () => {
  const pool = new Pool({ connectionString });
  try {
    await prepareDeskDecisionStorage(pool);
    const exactTerms = uniqueTerms();
    const { id, snapshot, candidate, quant, expiresAt } = bindSnapshot(evidenceSnapshot(), exactTerms);
    const draft = { id, owner, vault, network: 'hedera:testnet', terms: exactTerms, candidate, quant,
      snapshotDigest: snapshot.digest, expiresAt, coordination };
    const binding = deskActionBinding(draft);
    const proposal = { decisionId: id, action: binding, actor: coordination.analyst, sequence: 12,
      status: 'PROPOSED', candidate: candidate.id, calldata: candidate.calldata, quant, evidenceDigest: snapshot.digest, expiresAt };
    const verdict = { ...proposal, actor: coordination.risk, sequence: 13, proposalSequence: 12, status: 'APPROVE' };
    const risk = checkDeskVerdict({ decision: draft, proposal, verdict, now: decisionAt });
    const decision = await createDeskDecision(pool, inputFor({ snapshot, candidate, exactTerms, expiresAt }), { verifiedOperator: true });
    assert.equal(decision.id, id);
    assert.equal(decision.status, 'pending-approval');
    assert.equal(decision.snapshotDigest, snapshot.digest);
    assert.equal(decision.snapshot.digest, snapshot.digest);
    assert.equal(decision.proposal.snapshotDigest, snapshot.digest);
    assert.equal(decision.proposal.quant.sha256, quant.sha256);

    const withRisk = await recordDeskRisk(pool, { owner, id, coordination, risk });
    assert.equal(withRisk.risk.binding, risk.binding);
    const reloaded = await readDeskDecision(pool, { owner, id });
    assert.equal(reloaded.expiresAt, expiresAt);
    assert.deepEqual(checkDeskVerdict({ decision: reloaded, proposal, verdict, now: decisionAt }), risk);
    assert.deepEqual(assertStoredRisk(reloaded, { now: decisionAt }), risk);
    await assert.rejects(recordDeskRisk(pool, { owner, id, coordination, risk: { ...risk, status: 'VETO' } }), /different Risk/);

    await assert.rejects(createDeskDecision(pool, {
      ...inputFor({ snapshot, candidate, exactTerms, expiresAt }),
      market: { ...market, venue: { ...market.venue, pool: '0.0.1' } },
    }, { verifiedOperator: true }), /snapshot pool differs/);
    await assert.rejects(createDeskDecision(pool, {
      ...inputFor({ snapshot, candidate, exactTerms, expiresAt }),
      market: { ...market, reference: { ...market.reference, source: 'other-reference' } },
    }, { verifiedOperator: true }), /snapshot reference differs/);

    const again = await attachDeskSnapshot(pool, { owner, id, snapshot });
    assert.equal(again.id, id);

    const other = evidenceSnapshot({ reference: { observedAt: decisionAt - 121 } });
    await assert.rejects(attachDeskSnapshot(pool, { owner, id, snapshot: { ...other, decisionId: id } }), /different snapshot/);

    const approved = await approveDeskDecision(pool, { owner, id, termsHash: decision.termsHash,
      approval: { transactionId: '0.0.1@1.1', verified: true } });
    assert.equal(approved.status, 'approved');
    assert.equal((await claimDeskSubmission(pool, { owner, id, termsHash: decision.termsHash })).status, 'submitting');

    const holdTerms = uniqueTerms();
    const hold = bindSnapshot(evidenceSnapshot({ reference: { observedAt: decisionAt - 121 } }), holdTerms);
    const vetoed = await createDeskDecision(pool,
      inputFor({ snapshot: hold.snapshot, candidate: hold.candidate, exactTerms: holdTerms, expiresAt: hold.expiresAt }),
      { verifiedOperator: true });
    assert.equal(vetoed.status, 'vetoed');
    assert.equal(vetoed.verdict.reason, 'REFERENCE_AGE');
    await assert.rejects(approveDeskDecision(pool, { owner, id: vetoed.id, termsHash: vetoed.termsHash,
      approval: { transactionId: '0.0.1@2.2' } }), /vetoed|pending/);
    assert.equal((await readDeskDecision(pool, { owner, id: vetoed.id })).snapshotDigest, hold.snapshot.digest);

    const lateTerms = uniqueTerms();
    const late = bindSnapshot(evidenceSnapshot(), lateTerms);
    const lateDecision = await createDeskDecision(pool,
      inputFor({ snapshot: late.snapshot, candidate: late.candidate, exactTerms: lateTerms, expiresAt: late.expiresAt }),
      { verifiedOperator: true });
    await approveDeskDecision(pool, { owner, id: lateDecision.id, termsHash: lateDecision.termsHash,
      approval: { transactionId: '0.0.1@5.5', verified: true }, now: decisionAt + 1 });
    await assert.rejects(claimDeskSubmission(pool, { owner, id: lateDecision.id, termsHash: lateDecision.termsHash,
      now: late.snapshot.expiresAt + 1 }), /expired|not current/i);
  } finally {
    await pool.end();
  }
});
