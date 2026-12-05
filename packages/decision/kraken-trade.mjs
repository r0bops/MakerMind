import { formatPrice, parsePrice } from './pool-price.mjs';

export async function readKrakenTrade(pair, { fetchImpl = fetch, now = Date.now } = {}) {
  const url = new URL('https://api.kraken.com/0/public/Trades');
  url.searchParams.set('pair', pair);
  url.searchParams.set('count', '1');
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(8_000),
    headers: { accept: 'application/json', 'user-agent': 'makermind/1.0' } });
  if (!response.ok) throw new Error(`Kraken returned HTTP ${response.status}`);
  const body = await response.json();
  const fetchedAt = Math.floor(now() / 1000);
  if (body.error?.length) throw new Error(`Kraken error: ${body.error.join(', ')}`);
  const trade = body.result?.[pair]?.at(-1);
  const observedAt = Math.floor(trade?.[2]);
  if (!Number.isSafeInteger(observedAt) || observedAt <= 0 || observedAt > fetchedAt + 5) {
    throw new Error(`Kraken returned no usable ${pair} trade timestamp`);
  }
  if (typeof trade[0] !== 'string' || !/^\d+(?:\.\d+)?$/.test(trade[0])) {
    throw new Error(`Kraken returned no usable ${pair} trade price`);
  }
  const price = parsePrice(trade[0].replace(/(\.\d{8})\d+$/, '$1'));
  const tradeId = trade[6] ?? trade[2];
  return {
    price: formatPrice(price), priceBaseUnits: price.toString(), observedAt, fetchedAt,
    observationKind: 'provider-timestamp', snapshot: `kraken:${pair}:trade:${tradeId}`, url: url.href,
  };
}
