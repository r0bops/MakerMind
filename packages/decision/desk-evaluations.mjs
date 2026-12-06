// One request queue for the allowlisted funded market. The dashboard can ask for
// a read. Only the worker constructs action terms from the verified snapshot.
import { randomUUID } from 'node:crypto';
import { transaction } from './postgres.mjs';

export async function prepareEvaluationStorage(pool) {
  await transaction(pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('desk-evaluation-schema'))");
    await client.query(`CREATE TABLE IF NOT EXISTS desk_evaluation (
      request_id uuid PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now(),
      phase text NOT NULL DEFAULT 'queued', decision_id text,
      result jsonb NOT NULL DEFAULT '{}', work jsonb, note text
    ); ALTER TABLE desk_evaluation ADD COLUMN IF NOT EXISTS trigger_receipt text UNIQUE;
    CREATE TABLE IF NOT EXISTS desk_evaluation_worker (singleton boolean PRIMARY KEY CHECK (singleton), seen_at timestamptz NOT NULL)`);
  });
}

export async function requestEvaluation(pool) {
  return transaction(pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('desk-evaluation-request'))");
    const { rows: [active] } = await client.query(`SELECT request_id FROM desk_evaluation
      WHERE trigger_receipt IS NULL AND (phase IN ('queued','publishing','tracking')
         OR created_at > now() - interval '1 minute')
      ORDER BY created_at DESC LIMIT 1`);
    if (active) return active.request_id;
    const id = randomUUID();
    await client.query('INSERT INTO desk_evaluation(request_id) VALUES ($1)', [id]);
    return id;
  });
}

// The pressure journal is written only after receipt verification. Queue first and
// acknowledge second so a worker restart between databases reuses the same ID.
export async function enqueueConfirmedBuys(pressurePool, decisionPool) {
  const { rows } = await pressurePool.query(`SELECT tx_id, result->>'evaluationRequestId' AS id
    FROM hedera_pressure_runs WHERE result->>'status'='confirmed'
    AND result ? 'evaluationRequestId' AND NOT (result ? 'evaluationQueued')
    ORDER BY block LIMIT 10`);
  for (const row of rows) {
    await decisionPool.query(`INSERT INTO desk_evaluation(request_id, trigger_receipt) VALUES ($1,$2)
      ON CONFLICT (request_id) DO NOTHING`, [row.id, row.tx_id]);
    await pressurePool.query(`UPDATE hedera_pressure_runs SET result=jsonb_set(result,'{evaluationQueued}','true')
      WHERE tx_id=$1`, [row.tx_id]);
  }
}

export async function readEvaluation(database, id) {
  const { rows: [row] } = await database.pool.query(`SELECT request_id, created_at, phase, decision_id, trigger_receipt, result, note
    FROM desk_evaluation WHERE ($1::uuid IS NULL OR request_id=$1) ORDER BY created_at DESC LIMIT 1`, [id]);
  if (!row) return null;
  const decision = row.decision_id && row.result.owner
    ? await database.read({ owner: row.result.owner, id: row.decision_id }) : null;
  return { requestId: row.request_id, createdAt: row.created_at, phase: row.phase,
    triggerReceipt: row.trigger_receipt, decisionId: row.decision_id, ...row.result, note: row.note, decision };
}

export async function saveEvaluation(client, requestId, phase, result, note = null, work = null) {
  const { rowCount } = await client.query(`UPDATE desk_evaluation SET phase=$2,
    decision_id=COALESCE(decision_id, $3), result=result || $4::jsonb, note=$5, work=COALESCE($6::jsonb, work)
    WHERE request_id=$1 AND ($3::text IS NULL OR decision_id IS NULL OR decision_id=$3)`,
  [requestId, phase, result.decisionId ?? null, JSON.stringify(result), note, work]);
  if (!rowCount) throw new Error('The evaluation is already bound to another decision');
}

export async function evaluationWorkerOnline(pool) {
  const { rows: [row] } = await pool.query("SELECT seen_at > now() - interval '2 minutes' AS online FROM desk_evaluation_worker WHERE singleton");
  return row?.online === true;
}
