import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { createJudgeClaims, reserveClaim } from '../judge-funding.mjs';

test('concurrent redemptions reserve one transfer and preserve wallet ownership', async () => {
  const connectionString = process.env.MAKERMIND_TEST_DATABASE_URL;
  assert.ok(connectionString, 'Set MAKERMIND_TEST_DATABASE_URL to a disposable database');
  const pool = new Pool({ connectionString });
  const address = randomUUID();
  let calls = 0;
  const prepare = async () => { calls++; return { transactionId: randomUUID(), toBytes: () => Buffer.from('signed') }; };
  try {
    await pool.query(createJudgeClaims);
    const rows = await Promise.all(Array.from({ length: 8 }, () => reserveClaim(pool, address, prepare)));
    assert.equal(calls, 1);
    assert.equal(new Set(rows.map(row => row.tx_id)).size, 1);
    const existing = randomUUID();
    const txId = randomUUID();
    await pool.query('INSERT INTO judge_wallet_claims(invite,address,tx_id,signed_bytes,funded) VALUES($1,$2,$3,$4,true)',
      [randomUUID(), existing, txId, Buffer.from('legacy')]);
    const oldGrant = await reserveClaim(pool, existing, prepare);
    assert.equal(oldGrant.tx_id, txId);
    assert.equal(oldGrant.funded, true);
    assert.equal(calls, 1);
    const second = await reserveClaim(pool, randomUUID(), prepare);
    assert.notEqual(second.tx_id, rows[0].tx_id);
  } finally { await pool.end(); }
});
