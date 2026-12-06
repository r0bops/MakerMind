import { openDeskDecisionStore } from '../../../../../decision/desk-decisions.mjs';
import { evaluationWorkerOnline, prepareEvaluationStorage, readEvaluation, requestEvaluation } from '../../../../../decision/desk-evaluations.mjs';

export const dynamic = 'force-dynamic';
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

let storageReady;
async function withLedger(operation) {
  const url = process.env.MAKERMIND_DECISIONS_DATABASE_URL;
  if (!url) return json({ error: 'The funded desk ledger is unavailable.' }, 503);
  const database = openDeskDecisionStore(url);
  try {
    await (storageReady ??= prepareEvaluationStorage(database.pool).catch(error => { storageReady = null; throw error; }));
    return await operation(database);
  } catch {
    return json({ error: 'The funded desk ledger is unavailable.' }, 503);
  } finally {
    await database.close();
  }
}

export function GET(request) {
  const id = new URL(request.url).searchParams.get('request');
  if (id !== null && !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) return json({ error: 'Invalid request ID' }, 400);
  return withLedger(async database => json({ evaluation: await readEvaluation(database, id), online: await evaluationWorkerOnline(database.pool) }));
}

export async function POST(request) {
  const origin = request.headers.get('origin');
  if (origin && URL.parse(origin)?.host !== (request.headers.get('host') ?? new URL(request.url).host)) return json({ error: 'Invalid origin' }, 403);
  const firstChunk = await request.body?.getReader().read();
  if (firstChunk?.value?.byteLength) return json({ error: 'The worker selects the verified market and exact terms.' }, 400);
  return withLedger(async database => {
    if (!await evaluationWorkerOnline(database.pool)) return json({ error: 'The funded desk evaluation worker is offline.' }, 503);
    return json({ requestId: await requestEvaluation(database.pool) }, 202);
  });
}
