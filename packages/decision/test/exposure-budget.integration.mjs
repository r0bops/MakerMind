import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { Pool } from 'pg';
import { claimExposureSigning, initializeBudget, prepareExposureStorage, readExposureBudget, readExposureLedger, reconcileExposure,
  recordExposureSubmission, releaseUnsignedExposure, renewExposureValuation, reserveExposure } from '../exposure-budget.mjs';

const connectionString = process.env.MAKERMIND_TEST_DATABASE_URL;
assert.ok(connectionString, 'Set MAKERMIND_TEST_DATABASE_URL to a disposable PostgreSQL database');
const poolFor = (application_name) => new Pool({ connectionString, application_name, max: 2 });
const validUntil = () => new Date(Date.now() + 30_000).toISOString();
const position = { id: 'historic-position', venue: 'saucerswap', kind: 'position', amount: '35000000' };
const order = { id: 'resting-order', venue: 'saucerswap', kind: 'order', amount: '20000000' };
const quote = { id: 'valid-quote', venue: 'uniswap', kind: 'quote', amount: '25000000' };
const reserve = (owner, id, venue) => ({ owner, id, venue, kind: 'position', valuation: 'valuation:1',
  amount: '15000000', termsHash: 'a'.repeat(64) });

test('independent venue workers cannot sign more exposure than one owner can afford', async () => {
  const run = randomUUID();
  const names = ['saucer-' + run, 'uniswap-' + run];
  const pools = names.map(poolFor);
  const controller = poolFor('controller-' + run);
  try {
    await prepareExposureStorage(controller);
    await initializeBudget(controller, { owner: run, capacity: '100000000', valuation: 'valuation:1',
      validUntil: validUntil(), observed: [position, order, quote] });
    const before = await readExposureBudget(controller, run);
    assert.equal(before.used, '80000000');
    assert.deepEqual(new Set(before.exposures.map(({ kind }) => kind)), new Set(['position', 'order', 'quote']));

    const barrier = await controller.connect();
    let requests;
    let bothBlocked = false;
    try {
      await barrier.query('BEGIN');
      await barrier.query('SELECT owner_id FROM exposure_mandate WHERE owner_id = $1 FOR UPDATE', [run]);
      const inputs = [reserve(run, 'hed1', 'saucerswap'), reserve(run, 'eth1', 'uniswap')];
      requests = Promise.all(inputs.map((params, index) => reserveExposure(pools[index], params)));
      for (let i = 0; i < 40; i++) {
        const { rows: [row] } = await controller.query(
          "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE application_name = ANY($1) AND wait_event_type = 'Lock'", [names],
        );
        if (row.waiting === 2) { bothBlocked = true; break; }
        await pause(50);
      }
    } finally {
      await barrier.query('ROLLBACK');
      barrier.release();
    }
    const results = await requests;
    assert.equal(bothBlocked, true, 'Both independent workers must contend on the owner row');
    assert.deepEqual(results.map(({ accepted }) => accepted).sort(), [false, true]);
    const [winner, loser] = results[0].accepted ? ['hed1', 'eth1'] : ['eth1', 'hed1'];
    const denied = results.find(({ accepted }) => !accepted);
    assert.equal(denied.reason, 'EXPOSURE_LIMIT');
    assert.equal((await readExposureBudget(controller, run)).available, '5000000');
    const claims = await Promise.all(pools.map((pool) => claimExposureSigning(pool, { owner: run, id: winner, termsHash: 'a'.repeat(64) })));
    assert.deepEqual(claims.sort(), [false, true]);
    assert.equal(await releaseUnsignedExposure(controller, { owner: run, id: winner }), false);
    await recordExposureSubmission(controller, { owner: run, id: winner, transactionId: 'fixture:tx1' });
    await recordExposureSubmission(controller, { owner: run, id: winner, transactionId: 'fixture:tx1' });
    assert.equal((await readExposureBudget(controller, run)).used, '95000000');

    const settlement = { owner: run, id: winner, transactionId: 'fixture:tx1', finalAmount: '10000000',
      evidence: 'fixture:confirmed-operation', sequence: '42' };
    await reconcileExposure(controller, settlement);
    await reconcileExposure(controller, settlement);
    assert.equal((await readExposureBudget(controller, run)).available, '10000000');
    await assert.rejects(reconcileExposure(controller, { ...settlement, finalAmount: '0', evidence: 'fixture:older', sequence: '41' }), /Older venue evidence/);
    await reconcileExposure(controller, { owner: run, id: quote.id, finalAmount: '0', evidence: 'fixture:quote-expired', sequence: '55' });
    assert.equal((await readExposureBudget(controller, run)).available, '35000000');
    assert.equal((await reserveExposure(controller, reserve(run, loser, results[0].accepted ? 'uniswap' : 'saucerswap'))).accepted, true);
    const held = await readExposureLedger(controller, run);
    assert.equal(held.reserved, '15000000', 'The reserved entry is shown separately from settled exposure');
    assert.equal(held.released, '0');
    assert.equal(await releaseUnsignedExposure(controller, { owner: run, id: loser }), true);
    assert.equal((await readExposureBudget(controller, run)).available, '35000000');
    const released = await readExposureLedger(controller, run);
    assert.equal(released.released, '15000000', 'A cancelled unsigned reservation is shown as released');
    assert.equal(released.available, '35000000');
    assert.equal(released.settled, '65000000', 'Settled entries remain in the owner ledger');
  } finally {
    await Promise.all([...pools, controller].map((pool) => pool.end()));
  }
});

test('a refreshed valuation covers all live entries and invalidates unsigned decisions from the old mark', async () => {
  const owner = randomUUID();
  const pool = poolFor('valuation-test');
  try {
    await prepareExposureStorage(pool);
    await initializeBudget(pool, { owner, capacity: '100000000', valuation: 'valuation:1', validUntil: validUntil(), observed: [position] });
    assert.equal((await reserveExposure(pool, reserve(owner, 'hed1', 'saucerswap'))).accepted, true);
    const refresh = { owner, previousValuation: 'valuation:1', valuation: 'valuation:2', validUntil: validUntil(), observed: [] };
    await assert.rejects(renewExposureValuation(pool, refresh), /all live exposure/);
    await renewExposureValuation(pool, { ...refresh, observed: [{ id: position.id, amount: '45000000', sequence: '3', evidence: 'fixture:valuation' }] });
    assert.equal(await claimExposureSigning(pool, { owner, id: 'hed1', termsHash: 'a'.repeat(64) }), false);
    assert.equal((await reserveExposure(pool, reserve(owner, 'hed2', 'saucerswap'))).reason, 'INVALID_VALUATION');
    assert.equal((await readExposureBudget(pool, owner)).available, '55000000');
  } finally {
    await pool.end();
  }
});
