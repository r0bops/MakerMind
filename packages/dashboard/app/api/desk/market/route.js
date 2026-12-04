// Live reference price for the desk, from the deepest pool of the chosen asset.
import { assetOf } from '../../../../lib/assets.js';

// Kept on globalThis so a dev reload does not throw the last reading away and re-hit the rate limit.
const cache = (globalThis.__makermindMarket2 ??= {});

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const asset = assetOf(new URL(request.url).searchParams.get('asset'));
  const cached = (cache[asset.id] ??= { at: 0, body: null });
  if (Date.now() - cached.at < 30_000 && cached.body) return Response.json(cached.body);
  try {
    const url = `https://api.geckoterminal.com/api/v2/networks/${asset.candles.network}/pools/${asset.candles.pool}/ohlcv/minute?aggregate=1&limit=360`;
    const response = await fetch(url, { headers: { accept: 'application/json' }, cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const rows = (await response.json()).data.attributes.ohlcv_list.map(([time, , , , close]) => [time * 1000, Number(close)]).reverse();
    if (rows.length < 12) throw new Error('too few candles');
    // EWMA of squared log returns, decay 0.94, scaled to an hour. Five-minute returns keep bid-ask bounce
    // out of the estimate, and each return is scaled by the minutes it spans because pools have quiet gaps.
    const sampled = rows.filter(([time], index) => index === rows.length - 1 || Math.floor(time / 300_000) !== Math.floor(rows[index + 1][0] / 300_000));
    const perMinute = (index) => Math.log(sampled[index][1] / sampled[index - 1][1]) ** 2 / Math.max(1, (sampled[index][0] - sampled[index - 1][0]) / 60_000);
    let variance = perMinute(1);
    for (let index = 2; index < sampled.length; index += 1) variance = 0.94 * variance + 0.06 * perMinute(index);
    cached.at = Date.now();
    cached.body = { asset: asset.id, source: `${asset.candles.source} (GeckoTerminal)`, live: true, price: rows.at(-1)[1], at: rows.at(-1)[0], hourlyVol: Math.sqrt(variance * 60), closes: rows.slice(-150) };
    return Response.json(cached.body);
  } catch (error) {
    cached.at = Date.now() - 15_000;   // back off before trying the source again
    if (cached.body) return Response.json({ ...cached.body, stale: true });
    return Response.json({ live: false, error: String(error.message ?? error) }, { status: 502 });
  }
}
