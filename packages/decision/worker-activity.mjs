import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { transaction } from './postgres.mjs';

const schema = `
CREATE TABLE IF NOT EXISTS worker_activity (
    id uuid PRIMARY KEY,
    actor text NOT NULL CHECK (actor IN ('Analyst', 'Quant engine', 'Risk Officer', 'Executor')),
    owner_id text,
    decision_id text NOT NULL,
    source text NOT NULL CONSTRAINT worker_activity_source_v2 CHECK (source IN ('hedera-testnet', 'local-model-replay', 'desk-scenario')),
    task text NOT NULL,
    started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '3 minutes',
    finished_at timestamptz,
    outcome text CHECK (outcome IN ('COMPLETED', 'FAILED'))
);
CREATE INDEX IF NOT EXISTS worker_activity_latest ON worker_activity(started_at DESC);
`;
const connect = (connectionString) => new Pool({ connectionString, max: 2, connectionTimeoutMillis: 2000,
  statement_timeout: 3000, allowExitOnIdle: true });
let writerPool;
let schemaReady;

export function prepareWorkerActivityStorage(pool) {
  return transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('makermind-worker-activity'))");
    await client.query(schema);
    await client.query(`DO $$ BEGIN
      IF EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'worker_activity'::regclass AND conname = 'worker_activity_source_check') THEN
        ALTER TABLE worker_activity DROP CONSTRAINT worker_activity_source_check,
          ADD CONSTRAINT worker_activity_source_v2 CHECK (source IN ('hedera-testnet', 'local-model-replay', 'desk-scenario'));
      END IF;
    END $$`);
    await client.query('ALTER TABLE worker_activity ADD COLUMN IF NOT EXISTS owner_id text, ADD COLUMN IF NOT EXISTS summary text');
  });
}

export async function withWorkerActivity({ actor, decisionId, source = 'hedera-testnet', task, owner, summarize }, work) {
  const connectionString = process.env.MAKERMIND_WORKER_ACTIVITY_DATABASE_URL;
  if (!connectionString) return work();

  writerPool ??= connect(connectionString);
  const id = randomUUID();
  try {
    schemaReady ??= prepareWorkerActivityStorage(writerPool);
    await schemaReady;
    await writerPool.query('INSERT INTO worker_activity(id, actor, owner_id, decision_id, source, task) VALUES($1,$2,$3,$4,$5,$6)',
      [id, actor, owner ?? process.env.MAKERMIND_WORKER_ACTIVITY_OWNER ?? null, decisionId, source, task]);
  } catch {
    schemaReady = undefined;
    console.error('Worker activity could not be recorded.');
    return work();
  }

  let outcome = 'FAILED';
  let result;
  try {
    result = await work();
    outcome = 'COMPLETED';
    return result;
  } finally {
    try {
      // Only store an explicitly selected public result. Provider responses and errors can contain credentials.
      const summary = outcome === 'COMPLETED' && summarize ? summarize(result) : null;
      await writerPool.query('UPDATE worker_activity SET finished_at=clock_timestamp(), outcome=$2, summary=$3 WHERE id=$1',
        [id, outcome, summary]);
    } catch {
      console.error('Worker completion could not be recorded.');
    }
  }
}

export function openWorkerActivityReader(connectionString, owner = null) {
  const pool = connect(connectionString);
  return async (actor = null) => {
    const { rows } = await pool.query(`
      SELECT id, actor, owner_id, decision_id, source, task, started_at, to_jsonb(recent)->>'summary' AS summary,
        CASE WHEN finished_at <= expires_at THEN finished_at WHEN expires_at <= now() THEN expires_at END AS ended_at,
        CASE WHEN finished_at <= expires_at THEN outcome WHEN expires_at <= now() THEN 'ACTIVITY_EXPIRED' END AS outcome
      FROM (
        SELECT * FROM worker_activity
        WHERE ($1::text IS NULL OR owner_id = $1) AND ($2::text IS NULL OR actor = $2)
        ORDER BY (finished_at IS NULL AND expires_at > now()) DESC, started_at DESC LIMIT 100
      ) AS recent ORDER BY started_at ASC`, [owner ?? null, actor]);
    return rows;
  };
}
