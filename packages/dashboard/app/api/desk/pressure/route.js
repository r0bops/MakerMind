import { pressureEnabled } from '../../../../../decision/hedera-pressure-runs.mjs';
import { simulateMarketPressure } from '../../../../../decision/hedera-market-pressure.mjs';

import { withWorkerActivity } from '../../../../../decision/worker-activity.mjs';
import { DEFAULT_HEDERA_OWNER } from '../../../../lib/verified';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const params = new URL(request.url).searchParams;
  const raw = params.get('bps') ?? '';
  const block = params.get('block');
  const bps = Number(raw);
  const headers = { 'Cache-Control': 'no-store' };
  if (!/^\d{1,3}$/.test(raw) || (bps !== 0 && bps < 5) || bps > 500) {
    return Response.json({ error: 'Choose a price move between 0.05% and 5%.' }, { headers, status: 400 });
  }
  if (block !== null && !/^[1-9]\d{0,14}$/.test(block)) {
    return Response.json({ error: 'Invalid baseline block.' }, { headers, status: 400 });
  }
  try {
    const read = () => simulateMarketPressure(bps, block);
    const quote = bps ? await withWorkerActivity({
      actor: 'Quant engine', owner: DEFAULT_HEDERA_OWNER, decisionId: `pressure:530:${block ?? 'latest'}:${bps}`,
      task: `Quoting a +${bps / 100}% buy against SaucerSwap position #530`,
      summarize: result => `Block ${result.block} · quoted input ${result.quotedInput} mmrUSD · ${result.reached ? 'target reachable' : 'input cap reached'}`,
    }, read) : await read();
    return Response.json({ ...quote, tradingEnabled: pressureEnabled() }, { headers });
  } catch {
    return Response.json({ error: 'The desk could not verify the pool and swap quote at the same Hedera block. Try again.' }, { headers, status: 503 });
  }
}
