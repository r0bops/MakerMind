import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { openWorkerActivityReader, withWorkerActivity } from '../worker-activity.mjs';

const database = process.env.MAKERMIND_WORKER_ACTIVITY_DATABASE_URL;
assert.ok(database, 'Set MAKERMIND_WORKER_ACTIVITY_DATABASE_URL to a disposable PostgreSQL database');

test('worker activity tracks overlapping jobs and clears crashed jobs without rewriting their outcomes', async () => {
  const pool = new Pool({ connectionString: database });
  const decisionId = randomUUID();
  const read = openWorkerActivityReader(database);
  const jobs = async () => (await read()).filter(({ decision_id }) => decision_id === decisionId);
  let release;
  let began;
  const gate = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { began = resolve; });
  const active = withWorkerActivity({ actor: 'Analyst', decisionId, task: 'buying a market signal' }, async () => {
    began();
    await gate;
    return 'unchanged result';
  });
  try {
    await started;
    const [original] = await jobs();
    assert.equal(original.ended_at, null);
    const failure = new Error('Example worker failure');
    await assert.rejects(withWorkerActivity({ actor: 'Analyst', decisionId, source: 'local-model-replay', task: 'evaluating candidates' },
      () => { throw failure; }), (error) => error === failure);
    const overlapping = await jobs();
    assert.equal(overlapping.find(({ id }) => id === original.id).ended_at, null);
    assert.equal(overlapping.find(({ id }) => id !== original.id).outcome, 'FAILED');

    await pool.query("UPDATE worker_activity SET expires_at=clock_timestamp() - interval '1 second' WHERE id=$1", [original.id]);
    assert.equal((await jobs()).find(({ id }) => id === original.id).outcome, 'ACTIVITY_EXPIRED');
    release();
    assert.equal(await active, 'unchanged result');
    assert.equal((await jobs()).find(({ id }) => id === original.id).outcome, 'ACTIVITY_EXPIRED');

    const isolatedOwner = 'owner-' + decisionId;
    await withWorkerActivity({ actor: 'Analyst', owner: isolatedOwner, decisionId: decisionId + '-owner', task: 'owned work', summarize: result => 'public result ' + result }, async () => 'ok');
    const byActor = openWorkerActivityReader(database, isolatedOwner);
    const owned = await byActor('Analyst');
    assert.deepEqual(await byActor('Risk Officer'), []);
    assert.equal(owned.length, 1);
    assert.equal(owned[0].owner_id, isolatedOwner);
    assert.equal(owned[0].summary, 'public result ok');
    assert.equal((await openWorkerActivityReader(database, 'another-owner')()).length, 0);
  } finally {
    release();
    await active;
    await pool.end();
  }
});
