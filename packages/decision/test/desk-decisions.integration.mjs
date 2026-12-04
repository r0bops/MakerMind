import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Pool } from 'pg';
import { approveDeskDecision, claimDeskSubmission, createDeskDecision, expireDeskDecisions, prepareDeskDecisionStorage,
  readDeskDecision, reconcileDeskDecision, recordDeskSubmission, rejectDeskDecision } from '../desk-decisions.mjs';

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
    await recordDeskSubmission(pool, { owner, id: decision.id, transactionId: '0.0.1@3.3' });
    await recordDeskSubmission(pool, { owner, id: decision.id, transactionId: '0.0.1@3.3' });
    await assert.rejects(recordDeskSubmission(pool, { owner, id: decision.id, transactionId: '0.0.1@4.4' }), /different transaction/i);
    const settled = await reconcileDeskDecision(pool, { owner, id: decision.id, receipt: { transactionId: '0.0.1@3.3', status: 'SUCCESS' } });
    assert.equal(settled.status, 'settled');
    const replay = await reconcileDeskDecision(pool, { owner, id: decision.id, receipt: { transactionId: '0.0.1@3.3', status: 'SUCCESS' } });
    assert.equal(replay.status, 'settled');
    await assert.rejects(reconcileDeskDecision(pool, { owner, id: decision.id, receipt: { transactionId: '0.0.1@3.3', status: 'FAILED' } }), /two outcomes/i);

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
  } finally {
    await pool.end();
  }
});
