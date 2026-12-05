import { createJudgeClaims } from './judge-funding.mjs';
import { createRuns } from './hedera-pressure-runs.mjs';
import { Pool } from 'pg';
import { prepareExposureStorage } from './exposure-budget.mjs';
import { prepareSignalStorage } from './signal-budget.mjs';
import { prepareWorkerActivityStorage } from './worker-activity.mjs';

const connectionString = process.env.MAKERMIND_LOCAL_DATABASE_URL;
if (!connectionString) throw new Error('Set MAKERMIND_LOCAL_DATABASE_URL to the local ledger');

const pool = new Pool({ connectionString });
try {
  await pool.query(createRuns);
  await pool.query(createJudgeClaims);
  await prepareExposureStorage(pool);
  await prepareSignalStorage(pool);
  await prepareWorkerActivityStorage(pool);
  console.log('MakerMind local ledger is ready.');
} finally {
  await pool.end();
}
