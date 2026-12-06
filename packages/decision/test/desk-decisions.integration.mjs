import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Pool } from 'pg';
import { AccountId, Client, ContractExecuteTransaction, PrivateKey, Transaction, TransactionId } from '@hiero-ledger/sdk';
import { approveDeskDecision, claimDeskSubmission, createDeskDecision, expireDeskDecisions, prepareDeskDecisionStorage,
  readDeskDecision, readSignedDeskSubmission, reconcileDeskDecision, recordDeskSubmission, rejectDeskDecision } from '../desk-decisions.mjs';

const connectionString = process.env.MAKERMIND_TEST_DATABASE_URL;
assert.ok(connectionString, 'Set MAKERMIND_TEST_DATABASE_URL to a disposable PostgreSQL database');
const scoreInput = JSON.parse(readFileSync(new URL('../fixtures/quant-scoring.json', import.meta.url), 'utf8')).input;
const now = Math.floor(Date.now() / 1000);

function input(owner, overrides = {}) {
  const terms = { serial: '493', liquidity: '3000000000', positionLiquidity: '5000000000',
    amount0Min: '1', amount1Min: '1', nonce: '7', deadline: now + 1800, maxHbarFee: '0' };
  return {
    owner, vault: '0.0.11722277', network: 'hedera:testnet', asset: 'tsla', action: 'reduction',
    terms, expiresAt: new Date((now + 3600) * 1000).toISOString(), scoreInput,
    mandate: { active: true, owner, vault: '0.0.11722277', network: 'hedera:testnet', autoReduce: true,
      maxReductionBps: 6000, positionLiquidity: '5000000000', expiry: now + 7200, maxHbarFee: '200000000', maxActionsPerDay: 2 },
    ...overrides,
  };
}

test('each desk store initializes independently and retries a failed migration', async () => {
  const admin = new Pool({ connectionString });
  const schemas = [0, 1].map(() => 'desk_' + randomUUID().replaceAll('-', ''));
  const [first, second] = schemas.map(schema => new Pool({ connectionString, options: '-csearch_path=' + schema }));
  const owner = randomUUID();
  try {
    await admin.query('CREATE SCHEMA ' + schemas[0]);
    const decision = await createDeskDecision(first, input(owner));
    const lookup = { owner, id: decision.id };
    await assert.rejects(readDeskDecision(second, lookup), { code: '3F000' });
    assert.equal((await readDeskDecision(first, lookup)).id, decision.id);
    await admin.query('CREATE SCHEMA ' + schemas[1]);
    assert.deepEqual(await Promise.all([readDeskDecision(second, lookup), readDeskDecision(second, lookup)]), [null, null]);
    assert.equal((await createDeskDecision(second, input(owner))).id, decision.id);
  } finally {
    await Promise.all([first.end(), second.end()]);
    try {
      for (const schema of schemas) await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    } finally { await admin.end(); }
  }
});

test('a veto, a wrong owner, exact-terms approval and a single submission stay authoritative', async () => {
  const pool = new Pool({ connectionString });
  const owner = randomUUID();
  try {
    await prepareDeskDecisionStorage(pool);
    const decision = await createDeskDecision(pool, input(owner));
    assert.equal(decision.status, 'pending-approval');
    assert.equal(decision.verdict.status, 'APPROVE');
    assert.equal(decision.quant.sha256.length, 64);
    assert.equal(decision.terms.serial, '493');
    assert.equal(await readDeskDecision(pool, { owner: randomUUID(), id: decision.id }), null);

    const vetoed = await createDeskDecision(pool, input(owner, { terms: { ...input(owner).terms, nonce: '8' },
      mandate: { ...input(owner).mandate, maxReductionBps: 3000 } }));
    assert.equal(vetoed.status, 'vetoed');
    assert.equal(vetoed.verdict.reason, 'MANDATE_SIZE_LIMIT');
    await assert.rejects(approveDeskDecision(pool, { owner, id: vetoed.id, termsHash: vetoed.termsHash,
      approval: { transactionId: '0.0.1@1.1' } }), /vetoed|pending/i);

    await assert.rejects(approveDeskDecision(pool, { owner: randomUUID(), id: decision.id, termsHash: decision.termsHash,
      approval: { transactionId: '0.0.1@1.1' } }), /owner/i);
    await assert.rejects(approveDeskDecision(pool, { owner, id: decision.id, termsHash: '0'.repeat(64),
      approval: { transactionId: '0.0.1@1.1' } }), /terms/i);

    const approved = await approveDeskDecision(pool, { owner, id: decision.id, termsHash: decision.termsHash,
      approval: { transactionId: '0.0.1@2.2', verified: true } });
    assert.equal(approved.status, 'approved');
    const again = await approveDeskDecision(pool, { owner, id: decision.id, termsHash: decision.termsHash,
      approval: { transactionId: '0.0.1@2.2', verified: true } });
    assert.equal(again.status, 'approved');

    const claimed = await claimDeskSubmission(pool, { owner, id: decision.id, termsHash: decision.termsHash });
    assert.equal(claimed.status, 'submitting');
    assert.equal((await claimDeskSubmission(pool, { owner, id: decision.id, termsHash: decision.termsHash })).status, 'submitting');
    const client = Client.forTestnet();
    let submission;
    try {
      const tx = new ContractExecuteTransaction().setContractId('0.0.11722277')
        .setTransactionId(TransactionId.generate('0.0.123')).setNodeAccountIds([AccountId.fromString('0.0.3')])
        .setGas(500000).setFunctionParameters(Uint8Array.of(1, 2, 3, 4)).freezeWith(client);
      await tx.sign(PrivateKey.generateECDSA());
      submission = { owner, id: decision.id, transactionId: tx.transactionId.toString(),
        signedBytes: Buffer.from(tx.toBytes()).toString('base64') };
    } finally {
      client.close();
    }
    await recordDeskSubmission(pool, submission);
    await recordDeskSubmission(pool, submission);
    const saved = await readSignedDeskSubmission(pool, submission);
    assert.equal(saved.signedBytes, submission.signedBytes);
    const retry = Transaction.fromBytes(Buffer.from(saved.signedBytes, 'base64'));
    assert.equal(retry.transactionId.toString(), submission.transactionId);
    assert.equal(Buffer.from(retry.toBytes()).toString('base64'), submission.signedBytes);
    assert.equal((await readDeskDecision(pool, submission)).submission.signedBytes, undefined);
    await assert.rejects(recordDeskSubmission(pool, { ...submission, signedBytes: 'changed' }), /bytes changed/);
    await assert.rejects(recordDeskSubmission(pool, { owner, id: decision.id, transactionId: '0.0.1@4.4' }), /different transaction/i);
    const settled = await reconcileDeskDecision(pool, { owner, id: decision.id, receipt: { transactionId: submission.transactionId, status: 'SUCCESS' } });
    assert.equal(settled.status, 'settled');
    const replay = await reconcileDeskDecision(pool, { owner, id: decision.id, receipt: { transactionId: submission.transactionId, status: 'SUCCESS' } });
    assert.equal(replay.status, 'settled');
    await assert.rejects(reconcileDeskDecision(pool, { owner, id: decision.id, receipt: { transactionId: submission.transactionId, status: 'FAILED' } }), /two outcomes/i);

    const rejected = await createDeskDecision(pool, input(owner, { terms: { ...input(owner).terms, nonce: '9' } }));
    assert.equal((await rejectDeskDecision(pool, { owner, id: rejected.id })).status, 'rejected');
    await assert.rejects(claimDeskSubmission(pool, { owner, id: rejected.id, termsHash: rejected.termsHash }), /not approved/i);
    const expiring = await createDeskDecision(pool, input(owner, { terms: { ...input(owner).terms, nonce: '10' },
      expiresAt: new Date((now - 1) * 1000).toISOString() }));
    const expired = await expireDeskDecisions(pool, owner);
    assert.equal(expired.find(({ id }) => id === expiring.id).status, 'expired');
    await assert.rejects(claimDeskSubmission(pool, { owner, id: expiring.id, termsHash: expiring.termsHash }), /expired|not approved/i);
  } finally {
    await pool.end();
  }
});

test('a decision is idempotent for the same exact terms and cannot be re-bound', async () => {
  const pool = new Pool({ connectionString });
  const owner = randomUUID();
  try {
    await prepareDeskDecisionStorage(pool);
    const first = await createDeskDecision(pool, input(owner));
    const second = await createDeskDecision(pool, input(owner));
    assert.equal(second.id, first.id);
    assert.equal(second.status, 'pending-approval');
    const changed = await createDeskDecision(pool, input(owner, { terms: { ...input(owner).terms, liquidity: '2999999999' } }));
    assert.notEqual(changed.id, first.id, 'Different exact terms create a different decision, not a re-bound approval');
    const expired = await createDeskDecision(pool, input(owner, { expiresAt: new Date((now + 900) * 1000).toISOString() }));
    assert.notEqual(expired.id, first.id, 'A different bounded expiry is a different decision ID');
  } finally {
    await pool.end();
  }
});
