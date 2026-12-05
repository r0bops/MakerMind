import { openWorkerActivityReader } from '../../../../../decision/worker-activity.mjs';
import { DEFAULT_HEDERA_OWNER } from '../../../../lib/verified';

export const dynamic = 'force-dynamic';
const workers = new Set(['Analyst', 'Quant engine', 'Risk Officer', 'Executor']);
const headers = { 'Cache-Control': 'no-store' };
let reader;
export async function GET(request) {
  const actor = new URL(request.url).searchParams.get('actor');
  if (!workers.has(actor)) return Response.json({ error: 'Unknown worker.' }, { status: 400, headers });
  const database = process.env.MAKERMIND_WORKER_ACTIVITY_DATABASE_URL;
  if (database) {
    try {
      reader ??= openWorkerActivityReader(database, DEFAULT_HEDERA_OWNER);
      const rows = await reader(actor);
      return Response.json({ actor, owner: DEFAULT_HEDERA_OWNER, jobs: rows.map(row => ({
        id: row.id, task: row.task, decision: row.decision_id, source: row.source,
        started: row.started_at, ended: row.ended_at, outcome: row.outcome, summary: row.outcome === 'COMPLETED' ? row.summary : null,
      })) }, { headers });
    } catch { /* Report database failure separately from an empty journal. */ }
  }
  return Response.json({ error: 'Worker journal unavailable. Reconnecting…' }, { status: 503, headers });
}
