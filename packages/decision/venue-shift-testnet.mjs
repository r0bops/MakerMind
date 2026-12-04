import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { prepareExposureStorage, recordVenueShiftAudit } from './exposure-budget.mjs';
import { preflightUniswapMint, robinhoodTestnetRpc } from './uniswap-v4-position.mjs';
import { prepareVenueShiftAudit, verifyVenueShiftAudit } from './venue-shift-audit.mjs';
import { journalVenueShiftMint, planVenueShift, prepareVenueShiftMint, reconcileVenueShift, stageVenueShift } from './venue-shift.mjs';

const [, , mode, ...files] = process.argv;
const counts = new Map([['plan', 1], ['stage', 2], ['mint', 2], ['journal', 3], ['reconcile', 2],
  ['prepare-audit', 2], ['verify-audit', 3]]);
if (files.length !== counts.get(mode)) {
  throw new Error('Usage: venue-shift-testnet.mjs plan <request.json> | stage <plan.json> <reduction-proof.json> | mint <plan.json> <staged.json> | journal <plan.json> <staged.json> <signed-transaction.txt> | reconcile <plan.json> <staged.json> | prepare-audit <plan.json> <staged.json> | verify-audit <plan.json> <staged.json> <sequence>');
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const [input, record, extra] = files;
const plan = readJson(input);

async function withLedger(operation, { prepareStorage = true } = {}) {
  const connectionString = process.env.MAKERMIND_VENUE_SHIFT_DATABASE_URL;
  if (!connectionString) throw new Error('Set MAKERMIND_VENUE_SHIFT_DATABASE_URL to the shared owner exposure ledger');
  const pool = new Pool({ connectionString });
  try {
    if (prepareStorage) await prepareExposureStorage(pool);
    return await operation(pool);
  } finally {
    await pool.end();
  }
}

let result;
switch (mode) {
  case 'plan':
    result = planVenueShift(plan);
    break;
  case 'stage': {
    if (plan.action !== 'SHIFT') throw new Error('A planned shift is required');
    const preflight = await preflightUniswapMint(robinhoodTestnetRpc, plan.mint);
    if (preflight.blockers.some((blocker) => blocker !== 'PERMIT2_APPROVALS_PENDING')) {
      result = { state: 'BLOCKED', preflight };
    } else {
      const staged = await withLedger((pool) => stageVenueShift(pool, plan, record));
      result = { state: staged.status.state ?? staged.status.reason, staged, preflight };
    }
    break;
  }
  case 'mint':
    result = await withLedger((pool) => prepareVenueShiftMint(pool, plan, readJson(record).staged, robinhoodTestnetRpc));
    break;
  case 'journal':
    result = await withLedger((pool) => journalVenueShiftMint(pool, plan, readJson(record).staged, readFileSync(extra, 'utf8').trim()));
    break;
  case 'reconcile':
    result = await withLedger((pool) => reconcileVenueShift(pool, plan, readJson(record).staged, robinhoodTestnetRpc));
    break;
  case 'prepare-audit':
  case 'verify-audit': {
    result = await withLedger(async (pool) => {
      const staged = readJson(record).staged;
      const evidence = await reconcileVenueShift(pool, plan, staged, robinhoodTestnetRpc, undefined, { verifyOnly: true });
      if (mode === 'prepare-audit') return prepareVenueShiftAudit(evidence);
      const publication = await verifyVenueShiftAudit(evidence, extra);
      await recordVenueShiftAudit(pool, {
        owner: plan.owner, id: `robinhood-testnet:uniswap-v4:shift:${publication.sourceTx}`,
      }, publication);
      return publication;
    }, { prepareStorage: false });
    break;
  }
}

console.log(JSON.stringify(result, (_, value) => typeof value === 'bigint' ? value.toString() : value, 2));
