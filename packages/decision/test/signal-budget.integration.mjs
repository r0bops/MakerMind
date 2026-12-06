import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Pool } from 'pg';
import { abandonUnpreparedSignalPayment, confirmSignalSpend, initializeSignalBudget, journalSignedSignalPayment,
  readSignalBudget, reserveSignalSpend } from '../signal-budget.mjs';

const connectionString = process.env.MAKERMIND_TEST_DATABASE_URL;
assert.ok(connectionString, 'Set MAKERMIND_TEST_DATABASE_URL to a disposable PostgreSQL database');

test('two purchases cannot claim the same signing allowance and an unresolved signed payment stays allocated', async () => {
  const pool = new Pool({ connectionString, max: 3 });
  const buyer = randomUUID();
  const decisionId = 'desk:' + 'c'.repeat(64);
  const inputs = (resource) => ({ buyer, resource, decisionId, amount: '2500000', merchant: 'merchant-fixture' });
  try {
    await initializeSignalBudget(pool, buyer, '2500000');
    await assert.rejects(readSignalBudget(pool, randomUUID()), /spending limit is required/);
    assert.deepEqual(await reserveSignalSpend(pool, { ...inputs('preview'), checkOnly: true }), { accepted: true, signNow: false });
    assert.equal((await readSignalBudget(pool, buyer)).allocated, '0');
    const proposals = ['reference-a', 'reference-b'];
    const results = await Promise.all(proposals.map((resource) => reserveSignalSpend(pool, inputs(resource))));
    assert.equal(results.filter((result) => result.signNow).length, 1);
    assert.equal(results.find((result) => !result.accepted).reason, 'SIGNAL_BUDGET_EXHAUSTED');
    const resource = proposals[results.findIndex(({ signNow }) => signNow)];
    await assert.rejects(reserveSignalSpend(pool, { ...inputs(resource), decisionId: 'desk:' + 'a'.repeat(64) }), /different decision/);
    await assert.rejects(reserveSignalSpend(pool, { ...inputs(resource), decisionId: null }), /different decision/);
    assert.equal((await reserveSignalSpend(pool, inputs(resource))).decision_id, decisionId);
    const transactionId = 'payment-fixture:' + buyer;
    await journalSignedSignalPayment(pool, { buyer, resource, payload: { signed: 'fixture' }, transactionId });
    await abandonUnpreparedSignalPayment(pool, { buyer, resource });
    assert.equal((await reserveSignalSpend(pool, inputs(resource))).signNow, false);
    assert.equal((await readSignalBudget(pool, buyer)).available, '0');
    await assert.rejects(confirmSignalSpend(pool, { buyer, resource, settlement: { success: true }, transactionId: 'wrong' }), /does not match/);
    const receipt = { buyer, resource, settlement: { success: true }, transactionId };
    const observation = { withSignal: 'DIVERGENT', count: 10 };
    await confirmSignalSpend(pool, { ...receipt, observation });
    await confirmSignalSpend(pool, receipt);
    await assert.rejects(confirmSignalSpend(pool, { ...receipt, observation: { count: 11 } }), /does not match/);
    const row = await reserveSignalSpend(pool, inputs(resource));
    assert.deepEqual(row.signal_observation, observation);
    assert.equal((await readSignalBudget(pool, buyer)).settled, '2500000');
    assert.equal((await reserveSignalSpend(pool, inputs('next'))).reason, 'SIGNAL_BUDGET_EXHAUSTED');
  } finally {
    await pool.end();
  }
});
