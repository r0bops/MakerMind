import { openVenueShiftActivityReader } from './bridge-activity-reader.mjs';
import recenter from './fixtures/venue-shift-recenter.json' with { type: 'json' };

export async function readDeskVenueShifts({ connectionString, owner }) {
  if (!connectionString) return { status: 'unavailable', reason: 'The venue shift journal is not configured.', source: 'venue-settlement-journal', shifts: [] };
  if (!owner) return { status: 'unavailable', reason: 'No verified owner was supplied.', source: 'venue-settlement-journal', shifts: [] };
  const read = openVenueShiftActivityReader(connectionString, owner);
  const rows = await read(null);
  const shifts = rows.map(({ observed_at: at, payload }) => ({
    at: new Date(at).toISOString(),
    sourceTx: payload.sourceTx,
    destinationTx: payload.destinationTx,
    exposure: payload.exposure,
    tokenId: payload.tokenId,
    hcs: payload.hcsPublication ?? null,
    sourceUrl: payload.sourceTx ? `https://hashscan.io/testnet/transaction/${payload.sourceTx}` : null,
    destinationUrl: payload.destinationTx ? `https://explorer.testnet.chain.robinhood.com/tx/${payload.destinationTx}` : null,
    hcsUrl: payload.hcsPublication?.topic && payload.hcsPublication?.sequence
      ? `https://testnet.mirrornode.hedera.com/api/v1/topics/${payload.hcsPublication.topic}/messages/${payload.hcsPublication.sequence}` : null,
  }));
  return { status: shifts.length ? 'live' : 'empty', shifts, recenter, observedAt: new Date().toISOString(), source: 'venue-settlement-journal' };
}
