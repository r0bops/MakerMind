import { readDeskExposure } from '../../../../../decision/desk-exposure.mjs';
import { BUDGET_DATABASE_URL, verifiedOwner } from '../../../../lib/verified.js';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const owner = verifiedOwner(request);
  try {
    const ledger = await readDeskExposure({ connectionString: BUDGET_DATABASE_URL, owner });
    return Response.json({ ...ledger, owner, network: 'hedera:testnet' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return Response.json({ status: 'unavailable', owner, source: 'owner-exposure-ledger',
      reason: error.message, observedAt: new Date().toISOString() }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
