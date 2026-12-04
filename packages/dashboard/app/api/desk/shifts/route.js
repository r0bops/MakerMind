import { readDeskVenueShifts } from '../../../../../decision/desk-shifts.mjs';
import { SHIFT_DATABASE_URL, verifiedOwner } from '../../../../lib/verified.js';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const owner = verifiedOwner(request);
  try {
    const shifts = await readDeskVenueShifts({ connectionString: SHIFT_DATABASE_URL, owner });
    return Response.json({ ...shifts, owner, network: 'hedera:testnet' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return Response.json({ status: 'unavailable', owner, source: 'venue-settlement-journal', shifts: [],
      reason: error.message, observedAt: new Date().toISOString() }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
