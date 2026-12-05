import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { createJudgeClaims, reserveClaim } from '../judge-funding.mjs';

test('concurrent redemptions reserve one transfer and preserve wallet ownership', async () => {
  const connectionString = process.env.MAKERMIND_TEST_DATABASE_URL;
  assert.ok(connectionString, 'Set MAKERMIND_TEST_DATABASE_URL to a disposable database');
  const pool = new Pool({ connectionString });
  const claim = { digest: randomUUID(), address: randomUUID() };
  let calls = 0;
  const prepare = async () => { calls++; return { transactionId: randomUUID(), toBytes: () => Buffer.from('signed') }; };
  try {
    await pool.query(createJudgeClaims);
    const rows = await Promise.all(Array.from({ length: 8 }, () => reserveClaim(pool, claim, prepare)));
    assert.equal(calls, 1);
    assert.equal(new Set(rows.map(row => row.tx_id)).size, 1);
    await assert.rejects(reserveClaim(pool, { ...claim, address: randomUUID() }, prepare), /another wallet/);
    await assert.rejects(reserveClaim(pool, { ...claim, digest: randomUUID() }, prepare), /already claimed/);
    const second = await reserveClaim(pool, { digest: randomUUID(), address: randomUUID() }, prepare);
    assert.notEqual(second.tx_id, rows[0].tx_id);
  } finally { await pool.end(); }
});
