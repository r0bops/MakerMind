// Live RWA reference for the funded USDG/TSLA position.
//
// The reference is deliberately separate from the executable Uniswap quote:
// Robinhood publishes the underlying equity quote, Kraken publishes the
// USDG/USD conversion, and the Uniswap v4 pool is the venue. The REST quote is
// a benchmark for the test token because it is deployed on Robinhood Chain
// mainnet (4663), not the funded testnet (46630).
import { readTradingApiQuote, unavailableTradingQuote } from './uniswap-trading-api.mjs';
import { validatePriceMark } from './price-mark.mjs';

const BPS = 10_000n;
const PRICE_DECIMALS = 8;
const PRICE_SCALE = 10n ** BigInt(PRICE_DECIMALS);
const E18 = 10n ** 18n;
const ROBINHOOD_API = 'https://api.robinhood.com/rhj';
const KRAKEN_API = 'https://api.kraken.com/0/public/Ticker';
const MARKET_TIME_ZONE = 'America/New_York';
const REGULAR_OPEN_MINUTES = 9 * 60 + 30;
const REGULAR_CLOSE_MINUTES = 16 * 60;

const SOURCE = 'robinhood-rhq-tsla-usdg';
const DECIMAL = /^\d+(?:\.\d+)?$/;

export const RWA_POLICY = Object.freeze({
  source: 'uniswap-v4-quote',
  decimals: PRICE_DECIMALS,
  maxAgeSeconds: 90,
  maxDivergenceBps: 100,
});

const must = (condition, message) => { if (!condition) throw new Error(message); };

export function parseDecimal(value, decimals, name = 'value') {
  if (typeof value !== 'string' || !DECIMAL.test(value)) throw new Error(`${name} must be a positive decimal string`);
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length > decimals) throw new Error(`${name} has more than ${decimals} decimal places`);
  const raw = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, '0'));
  must(raw > 0n, `${name} must be positive`);
  return raw;
}

export function formatDecimal(raw, decimals, { trim = false } = {}) {
  const scale = 10n ** BigInt(decimals);
  const whole = raw / scale;
  const fraction = (raw % scale).toString().padStart(decimals, '0');
  if (trim) return `${whole}.${fraction}`.replace(/\.?0+$/, '');
  return `${whole}.${fraction}`;
}

function easternParts(ms) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: MARKET_TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    weekday: 'short', hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const value = Object.fromEntries(parts.map(({ type, value: item }) => [type, item]));
  return {
    year: Number(value.year), month: Number(value.month), day: Number(value.day),
    hour: Number(value.hour), minute: Number(value.minute), second: Number(value.second),
    weekday: value.weekday,
  };
}

function easternTimestamp({ year, month, day }, hour, minute) {
  // Convert a New York wall-clock time to UTC. Iterating handles the DST edge.
  let candidate = Date.UTC(year, month - 1, day, hour, minute);
  for (let attempt = 0; attempt < 3; attempt++) {
    const parts = easternParts(candidate);
    const represented = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    const correction = Date.UTC(year, month - 1, day, hour, minute, 0) - represented;
    if (correction === 0) break;
    candidate += correction;
  }
  return candidate;
}

const isWeekday = (weekday) => weekday !== 'Sat' && weekday !== 'Sun';
const previousTradingDay = ({ year, month, day }) => {
  const date = new Date(Date.UTC(year, month - 1, day, 12));
  do { date.setUTCDate(date.getUTCDate() - 1); } while (!isWeekday(easternParts(date.getTime()).weekday));
  const parts = easternParts(date.getTime());
  return { year: parts.year, month: parts.month, day: parts.day };
};

export function marketSession(atMs, { halted = false } = {}) {
  must(Number.isFinite(atMs) && atMs > 0, 'A market observation time is required');
  const parts = easternParts(atMs);
  const minutes = parts.hour * 60 + parts.minute;
  const tradingDay = isWeekday(parts.weekday);
  const open = tradingDay && minutes >= REGULAR_OPEN_MINUTES && minutes < REGULAR_CLOSE_MINUTES;
  let lastClose;
  if (tradingDay && minutes >= REGULAR_CLOSE_MINUTES) lastClose = easternTimestamp(parts, 16, 0);
  else if (tradingDay && minutes < REGULAR_OPEN_MINUTES) lastClose = easternTimestamp(previousTradingDay(parts), 16, 0);
  else if (open) lastClose = easternTimestamp(previousTradingDay(parts), 16, 0);
  else lastClose = easternTimestamp(previousTradingDay(parts), 16, 0);
  const state = halted ? 'halted' : open ? 'open' : 'closed';
  return {
    state,
    label: halted ? 'Trading halted' : open ? 'US regular session open' : 'US regular session closed',
    timeZone: MARKET_TIME_ZONE,
    regularSession: { open: '09:30', close: '16:00' },
    isTradingDay: tradingDay,
    lastCloseAt: new Date(lastClose).toISOString(),
    lastCloseUnix: Math.floor(lastClose / 1000),
    observedAt: open ? new Date(atMs).toISOString() : new Date(lastClose).toISOString(),
    observationKind: open ? 'provider-quote' : 'inferred-last-close',
  };
}

function bestQuote(prices, symbol) {
  const quote = prices?.quotes?.find((item) => item.tokenSymbol === symbol);
  must(quote, `Robinhood returned no ${symbol} quote`);
  must(quote.currency === 'USD', `${symbol} quote is not denominated in USD`);
  return quote;
}

function assetFor(assets, symbol, chainId) {
  const asset = assets?.assets?.find((item) => item.tokenSymbol === symbol);
  must(asset, `Robinhood returned no ${symbol} asset`);
  must(asset.status === 'ASSET_STATUS_ACTIVE', `${symbol} is not active`);
  const deployment = asset.deployments?.find((item) => item.chainId === chainId);
  must(deployment, `${symbol} has no deployment on chain ${chainId}`);
  return { asset, deployment };
}

function tickerMid(ticker, pair) {
  const row = ticker?.result?.[pair] ?? Object.values(ticker?.result ?? {})[0];
  must(row && Array.isArray(row.a) && Array.isArray(row.b), `Kraken returned no ${pair} book`);
  const ask = parseDecimal(row.a[0], 8, `${pair} ask`);
  const bid = parseDecimal(row.b[0], 8, `${pair} bid`);
  must(ask >= bid, `${pair} ask is below its bid`);
  // Kraken quotes eight decimals. Normalize the midpoint to 18 decimals.
  return (ask + bid) * 10n ** 10n / 2n;
}

export function normalizeRobinhoodReference({ prices, assets, ticker, now = Date.now(),
  chainId = 4663, symbol = 'TSLA', policy = RWA_POLICY } = {}) {
  const quote = bestQuote(prices, symbol);
  const { asset, deployment } = assetFor(assets, symbol, chainId);
  const generatedAt = Date.parse(quote.generatedAt);
  must(Number.isFinite(generatedAt), 'Robinhood quote has no observation time');
  const multiplier = parseDecimal(asset.currentMultiplier, 18, 'currentMultiplier');
  const rawBid = parseDecimal(quote.bid, 18, 'TSLA bid');
  const rawAsk = parseDecimal(quote.ask, 18, 'TSLA ask');
  // tokenBid/tokenAsk are multiplier-adjusted. Fall back to the raw quote.
  const tokenBid = quote.tokenBid == null ? rawBid * multiplier / E18 : parseDecimal(quote.tokenBid, 18, 'TSLA token bid');
  const tokenAsk = quote.tokenAsk == null ? rawAsk * multiplier / E18 : parseDecimal(quote.tokenAsk, 18, 'TSLA token ask');
  must(tokenAsk >= tokenBid, 'TSLA token ask is below its bid');
  const usdgUsd = tickerMid(ticker, 'USDGUSD');
  const usdgPerTsla = (tokenBid + tokenAsk) * 10n ** 8n / (2n * usdgUsd);
  const bid = tokenBid * 10n ** 8n / usdgUsd;
  const ask = tokenAsk * 10n ** 8n / usdgUsd;
  const session = marketSession(now, { halted: quote.isTradingHalt === true });
  const observedAt = session.state === 'open' ? generatedAt : Math.min(generatedAt, session.lastCloseUnix * 1000);
  const ageSeconds = Math.max(0, Math.floor((now - observedAt) / 1000));
  const stale = ageSeconds > policy.maxAgeSeconds;
  const usable = session.state === 'open' && !stale;
  const status = session.state === 'halted' ? 'halted' : session.state === 'closed' ? 'closed' : stale ? 'stale' : 'live';
  const mark = {
    source: SOURCE,
    snapshot: `${symbol}/USDG@${new Date(generatedAt).toISOString()}`,
    decimals: policy.decimals,
    observedAt: Math.floor(observedAt / 1000),
    priceBaseUnits: usdgPerTsla.toString(),
  };
  return {
    status,
    source: SOURCE,
    symbol,
    pair: `${symbol}/USDG`,
    chainId,
    mapping: 'benchmark',
    mappingNote: `Robinhood REST deployment ${deployment.contractAddress} is on mainnet ${chainId}; the funded position is a test token on 46630.`,
    provider: {
      generatedAt: new Date(generatedAt).toISOString(),
      fetchedAt: new Date(now).toISOString(),
      currency: quote.currency,
      isTradingHalt: quote.isTradingHalt === true,
      dailyTradingVolume: quote.dailyTradingVolume ?? null,
    },
    session,
    marketObservationAt: new Date(observedAt).toISOString(),
    ageSeconds,
    stale,
    usable,
    multiplier: formatDecimal(multiplier, 18),
    quote: {
      bid: formatDecimal(bid, PRICE_DECIMALS),
      ask: formatDecimal(ask, PRICE_DECIMALS),
      mid: formatDecimal(usdgPerTsla, PRICE_DECIMALS),
      currency: 'USDG',
    },
    conversion: {
      pair: 'USDG/USD',
      source: 'kraken-ticker',
      mid: formatDecimal(usdgUsd, 18),
      fetchedAt: new Date(now).toISOString(),
      note: 'Kraken has no provider observation timestamp on this ticker; the fetch time is recorded separately.',
    },
    mark,
    policy,
  };
}

export async function fetchJson(url, { fetchImpl = fetch, timeoutMs = 8_000 } = {}) {
  const response = await fetchImpl(url, { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: 'application/json', 'user-agent': 'makermind/1.0' } });
  if (!response.ok) throw new Error(`${new URL(url).host} returned HTTP ${response.status}`);
  return response.json();
}

export async function readRobinhoodReference({ symbol = 'TSLA', now = Date.now(), fetchImpl = fetch } = {}) {
  const [prices, assets, ticker] = await Promise.all([
    fetchJson(`${ROBINHOOD_API}/prices/${encodeURIComponent(symbol)}`, { fetchImpl }),
    fetchJson(`${ROBINHOOD_API}/assets`, { fetchImpl }),
    fetchJson(`${KRAKEN_API}?pair=USDGUSD`, { fetchImpl }),
  ]);
  if (ticker?.error?.length) throw new Error(`Kraken returned ${ticker.error.join(', ')}`);
  return normalizeRobinhoodReference({ prices, assets, ticker, now, symbol });
}

// Use the block named in the mainnet route. A recent HTTP response alone cannot
// establish the age of a quote. The funded position is on a different chain.
async function mainnetRpc(method, params) {
  const response = await fetch('https://rpc.mainnet.chain.robinhood.com', {
    method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(8000),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!response.ok) throw new Error('Mainnet RPC unavailable');
  const body = await response.json();
  if (body.error) throw new Error('Mainnet RPC could not verify the quote');
  return body.result;
}

const ONCHAIN_SOURCE = 'uniswap-trading-api-robinhood-mainnet';
export async function afterHoursReference(equity, route, { rpc = mainnetRpc, now } = {}) {
  if (equity?.status !== 'closed' || equity.session?.state !== 'closed' || !equity.mark) return equity;
  if (!route?.pairVerified || route.status !== 'live' || route.network?.chainId !== '4663' ||
      route.pair !== 'TSLA/USDG' || route.direction !== 'SELL_BASE' || !/^\d+$/.test(route.block ?? '') ||
      !/^\d+$/.test(route.priceBaseUnits ?? '') || BigInt(route.priceBaseUnits) <= 0n) return equity;
  const tag = '0x' + BigInt(route.block).toString(16);
  const readBlock = () => rpc('eth_getBlockByNumber', [tag, false]);
  const [chain, firstRead] = await Promise.all([rpc('eth_chainId', []), readBlock()]);
  if (chain !== '0x1237') return equity;
  // The Trading API can see a sequencer block shortly before the public RPC indexes it.
  let block = firstRead;
  for (const delay of [500, 1000, 1500]) {
    if (block) break;
    await new Promise(resolve => setTimeout(resolve, delay));
    block = await readBlock();
  }
  if (!block?.number || BigInt(block.number) !== BigInt(route.block) ||
      !/^0x[0-9a-f]{64}$/i.test(block.hash) || !/^0x[0-9a-f]+$/i.test(block.timestamp)) return equity;
  const observedAt = Number(BigInt(block.timestamp));
  const ageSeconds = Math.floor((now ?? Date.now()) / 1000) - observedAt;
  if (!Number.isSafeInteger(observedAt) || ageSeconds < 0) return equity;
  const stale = ageSeconds > RWA_POLICY.maxAgeSeconds;
  const marketObservationAt = new Date(observedAt * 1000).toISOString();
  return {
    source: ONCHAIN_SOURCE, chainId: 4663, pair: route.pair, mapping: 'benchmark',
    session: equity.session, status: stale ? 'stale' : 'live', stale, usable: !stale, ageSeconds,
    marketObservationAt, quote: { bid: route.price, currency: 'USDG' },
    equityReference: { mid: equity.quote.mid, observedAt: equity.marketObservationAt },
    provider: { block: route.block, blockHash: block.hash, fetchedAt: route.fetchedAt, size: route.size.input },
    mark: { source: ONCHAIN_SOURCE, decimals: PRICE_DECIMALS, priceBaseUnits: route.priceBaseUnits,
      observedAt, snapshot: `4663:${block.hash}:${route.size.amountIn}:${route.output.amountOut}` },
  };
}

export async function readRwaMarket(size = '0.001') {
  const [equity, tradingApi] = await Promise.all([
    readRobinhoodReference().catch(() => ({ status: 'unavailable', source: SOURCE })),
    readTradingApiQuote({ size }).catch(unavailableTradingQuote),
  ]);
  const reference = await afterHoursReference(equity, tradingApi).catch(() => equity);
  return { reference, tradingApi, equity };
}

function gapBps(value, reference) {
  const difference = value >= reference ? value - reference : reference - value;
  return reference === 0n ? null : (difference * BPS / reference).toString();
}

export function buildRwaCheck({ reference, quote, now = Date.now(), policy = RWA_POLICY }) {
  if (!reference?.mark || !quote?.mark) {
    const reason = !reference?.mark ? 'REFERENCE_UNAVAILABLE' : 'QUOTE_UNAVAILABLE';
    return { status: 'unavailable', allowed: false, verdict: 'HOLD', reason,
      summary: reason === 'REFERENCE_UNAVAILABLE'
        ? 'The independent reference is unavailable. No action is permitted without a fresh benchmark.'
        : 'The executable quote is unavailable. No action is permitted without a venue quote.',
      reference: reference ?? null, quote: quote ?? null, policy };
  }
  const gate = validatePriceMark({ mark: quote.mark, reference: reference.mark, decisionAt: Math.floor(now / 1000), policy });
  const divergenceBps = reference.mark?.priceBaseUnits && quote.mark?.priceBaseUnits
    ? gapBps(BigInt(quote.mark.priceBaseUnits), BigInt(reference.mark.priceBaseUnits)) : null;
  let reason = gate.reason;
  if (reference.status === 'halted') reason = 'ASSET_HALTED';
  else if (reference.session?.state !== 'open' && reference.source !== ONCHAIN_SOURCE) reason = 'AFTER_HOURS_REFERENCE_UNAVAILABLE';
  else if (reference.status === 'stale') reason = 'REFERENCE_AGE';
  else if (reason == null && reference.mapping === 'benchmark' && divergenceBps != null
    && BigInt(divergenceBps) > BigInt(policy.maxDivergenceBps)) reason = 'MARK_DIVERGENCE';
  const allowed = reason == null && gate.valid;
  const verdict = allowed ? 'QUOTE_ELIGIBLE' : 'HOLD';
  const summary = allowed
    ? `The quote is executable inside the ${policy.maxDivergenceBps} bps price policy.`
    : reason === 'AFTER_HOURS_REFERENCE_UNAVAILABLE'
      ? 'The equity session is closed. The desk needs a verified mainnet token quote to evaluate a testnet swap after hours.'
      : reason === 'ASSET_HALTED'
        ? 'The asset is halted. No action is permitted until the provider clears the halt.'
        : reason === 'REFERENCE_AGE'
          ? 'The reference is older than the price policy allows. No action is permitted on a stale feed.'
          : reason === 'MARK_DIVERGENCE'
            ? `The executable quote is ${divergenceBps} bps away from the independent reference, above the ${policy.maxDivergenceBps} bps limit.`
            : reason === 'MARK_AGE'
              ? 'The executable quote is older than the price policy allows.'
              : 'The reference does not satisfy the deterministic price policy.';
  return {
    status: allowed ? 'eligible' : 'hold',
    allowed,
    verdict,
    reason,
    summary,
    gate,
    divergenceBps,
    referenceGap: { bps: divergenceBps, limitBps: String(policy.maxDivergenceBps) },
    reference,
    quote,
    policy,
  };
}

export function rwaPolicyCases({ reference: currentReference, equity, quote, now = Date.now(), policy = RWA_POLICY }) {
  const current = buildRwaCheck({ reference: currentReference, quote, now, policy });
  const reference = equity ?? currentReference;
  const referencePrice = reference?.mark?.priceBaseUnits ? BigInt(reference.mark.priceBaseUnits) : null;
  const cases = [{ id: 'current', label: 'Current provider response', synthetic: false, ...current }];
  if (reference?.mark) {
    const closed = { ...reference, source: SOURCE, status: 'closed', usable: false,
      session: { ...reference.session, state: 'closed', label: 'US regular session closed',
        observedAt: reference.session?.lastCloseAt ?? reference.session?.observedAt,
        observationKind: 'inferred-last-close' },
      marketObservationAt: reference.session?.lastCloseAt ?? reference.mark.observedAt,
      mark: { ...reference.mark, observedAt: reference.session?.lastCloseUnix ?? reference.mark.observedAt } };
    cases.push({ id: 'closed', label: 'Closed equity session without a token benchmark', synthetic: true,
      ...buildRwaCheck({ reference: closed, quote, now, policy }) });
    const openSession = { ...reference.session, state: 'open', label: 'US regular session open (synthetic)',
      observedAt: new Date(now).toISOString(), observationKind: 'synthetic-open-session' };
    const stale = { ...reference, status: 'stale', usable: false, stale: true, session: openSession,
      marketObservationAt: new Date((Math.floor(now / 1000) - policy.maxAgeSeconds - 1) * 1000).toISOString(),
      mark: { ...reference.mark, observedAt: Math.floor(now / 1000) - policy.maxAgeSeconds - 1 } };
    cases.push({ id: 'stale', label: 'Stale reference feed', synthetic: true,
      ...buildRwaCheck({ reference: stale, quote, now, policy }) });
    const halted = { ...reference, status: 'halted', usable: false, stale: false,
      session: { ...reference.session, state: 'halted', label: 'Trading halted (synthetic)',
        observedAt: new Date(now).toISOString(), observationKind: 'synthetic-halt' },
      marketObservationAt: new Date(now).toISOString(),
      mark: { ...reference.mark, observedAt: Math.floor(now / 1000) } };
    cases.push({ id: 'halted', label: 'Halted asset', synthetic: true,
      ...buildRwaCheck({ reference: halted, quote, now, policy }) });
    cases.push({ id: 'unavailable', label: 'Provider unavailable', synthetic: true,
      ...buildRwaCheck({ reference: { status: 'unavailable' }, quote, now, policy }) });
    if (referencePrice != null && quote?.mark?.priceBaseUnits) {
      const matched = { ...reference, status: 'live', usable: true,
        session: openSession, marketObservationAt: new Date(now).toISOString(), ageSeconds: 0, stale: false,
        mark: { ...reference.mark, observedAt: Math.floor(now / 1000),
          priceBaseUnits: BigInt(quote.mark.priceBaseUnits).toString() } };
      cases.push({ id: 'fresh', label: 'Matched fresh reference control', synthetic: true,
        ...buildRwaCheck({ reference: matched, quote, now, policy }) });
      const divergentPrice = referencePrice * 102n / 100n;
      const divergent = { ...reference, status: 'live', usable: true,
        session: openSession, marketObservationAt: new Date(now).toISOString(),
        mark: { ...reference.mark, observedAt: Math.floor(now / 1000), priceBaseUnits: divergentPrice.toString() } };
      cases.push({ id: 'divergent', label: 'Two percent divergent reference', synthetic: true,
        ...buildRwaCheck({ reference: divergent, quote, now, policy }) });
    }
  }
  return cases;
}
