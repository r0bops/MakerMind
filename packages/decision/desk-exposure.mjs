import { Pool } from 'pg';
import { readExposureLedger } from './exposure-budget.mjs';

export async function readDeskExposure({ connectionString, owner }) {
  if (!connectionString) return { status: 'unavailable', reason: 'The owner exposure ledger is not configured.', source: 'owner-exposure-ledger' };
  if (!owner) return { status: 'unavailable', reason: 'No verified owner was supplied.', source: 'owner-exposure-ledger' };
  const pool = new Pool({ connectionString, max: 2, connectionTimeoutMillis: 2500, statement_timeout: 4000, allowExitOnIdle: true });
  try {
    const ledger = await readExposureLedger(pool, owner);
    return { status: 'live', ...ledger };
  } finally {
    await pool.end().catch(() => {});
  }
}
