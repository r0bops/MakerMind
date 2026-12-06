'use client';

import { useEffect, useState } from 'react';
import { assetOf } from '../../lib/assets';

export function useMarketReading(enabled, assetId) {
  const [market, setMarket] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer;
    async function readMarket() {
      try {
        const response = await fetch('/api/desk/market?asset=' + assetId, { signal: controller.signal });
        const body = await response.json();
        if (!response.ok || body.asset !== assetId || !(body.price > 0) || !body.at || !body.closes?.length) {
          throw new Error('Market reference unavailable');
        }
        if (!controller.signal.aborted) { setMarket(body); setError(null); }
      } catch (reason) {
        if (!controller.signal.aborted) setError('Market reference unavailable. Retrying in 30 seconds.');
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(readMarket, 30_000);
      }
    }
    readMarket();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [enabled, assetId]);

  if (market?.asset !== assetId) return { error };
  const asset = assetOf(assetId);
  const bucketMs = 180_000;
  const end = (Math.floor(market.at / bucketMs) + 1) * bucketMs;
  return { market, error, chart: { title: asset.chart, subtitle: market.source || asset.candles.source, points: market.closes,
    domain: [end - 40 * bucketMs, end], bucketMs, digits: asset.digits, ranges: [], last: market.price,
    timeLabel: time => new Date(time).toISOString().slice(11, 16) + ' UTC' } };
}
