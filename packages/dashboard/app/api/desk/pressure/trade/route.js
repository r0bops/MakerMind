import { pressureStatus, submitPressure } from '../../../../../../decision/hedera-pressure-runs.mjs';

export const dynamic = 'force-dynamic';
const validBlock = block => typeof block === 'string' && /^[1-9]\d{0,17}$/.test(block);
const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
function errorResponse(error) {
  if (Number.isInteger(error.status) && error.status >= 400 && error.status < 600) return json({ error: error.message }, error.status);
  return json({ error: 'The trader could not verify the request. Check the existing run before trying again.' }, 503);
}

export async function GET(request) {
  const block = new URL(request.url).searchParams.get('block');
  if (!validBlock(block)) return json({ error: 'Invalid quote block.' }, 400);
  try { return json(await pressureStatus(block)); } catch (error) { return errorResponse(error); }
}

export async function POST(request) {
  if (request.headers.get('sec-fetch-site') === 'cross-site' || request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    return json({ error: 'Use the testnet desk to submit a JSON trade request.' }, 403);
  }
  const { block, bps } = await request.json().catch(() => ({})) ?? {};
  if (!validBlock(block) || !Number.isInteger(bps) || bps < 5 || bps > 500) return json({ error: 'Invalid pressure target or block.' }, 400);
  try { return json(await submitPressure(block, bps)); } catch (error) { return errorResponse(error); }
}
