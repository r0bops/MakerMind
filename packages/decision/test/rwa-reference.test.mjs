import assert from 'node:assert/strict';
import test from 'node:test';
import { buildLiveDecision, independentRiskReview } from '../decision-models.mjs';
import { afterHoursReference, buildRwaCheck, marketSession, normalizeRobinhoodReference, RWA_POLICY, rwaPolicyCases } from '../rwa-reference.mjs';
import { fundedPositionBinding, quotePriceScaled, validateQuoteSize } from '../robinhood-quote.mjs';
import { robinhoodPool } from '../uniswap-v4-position.mjs';

const generatedAt = '2026-12-07T15:00:00.000Z';
const openNow = Date.parse(generatedAt);
const token = '0x322F0929c4625eD5bAd873c95208D54E1c003b2d';
const prices = {
  quotes: [{
    tokenSymbol: 'TSLA', deployments: [{ contractAddress: token, chainId: 4663 }],
    bid: '400', ask: '400.2', tokenBid: '408', tokenAsk: '408.204',
    currency: 'USD', isTradingHalt: false, generatedAt, dailyTradingVolume: '1000',
  }],
};
const assets = {
  assets: [{
    tokenSymbol: 'TSLA', tokenName: 'Tesla • Robinhood Token', status: 'ASSET_STATUS_ACTIVE',
    currentMultiplier: '1.020000000000000000', deployments: [{ contractAddress: token, chainId: 4663 }],
  }],
};
const ticker = { error: [], result: { USDGUSD: { a: ['1.0010'], b: ['0.9990'] } } };
const quoteAt = (price, observedAt = openNow, snapshot = 'quote-1') => ({
  source: 'uniswap-v4-quote',
  mark: { source: 'uniswap-v4-quote', snapshot, decimals: 8,
    observedAt: Math.floor(observedAt / 1000), priceBaseUnits: price },
  price, block: { number: '1', hash: snapshot, timestamp: new Date(observedAt).toISOString() },
});

test('the executable quote is bound to the funded NFT 1103185, chain, manager and pool', () => {
  const binding = fundedPositionBinding();
  assert.equal(binding.tokenId, '1103185');
  assert.equal(binding.chainId, '46630');
  assert.equal(binding.poolId, robinhoodPool.id);
  assert.equal(binding.manager, robinhoodPool.manager);
  assert.match(binding.nft, /\/instance\/1103185$/);
  assert.throws(() => fundedPositionBinding({ poolId: `0x${'0'.repeat(64)}` }), /funded position pool/);
  assert.throws(() => fundedPositionBinding({ manager: '0x' + '1'.repeat(40) }), /funded position manager/);
  assert.throws(() => fundedPositionBinding({ poolKey: [...robinhoodPool.key.slice(0, 4), '0x' + '1'.repeat(40)] }), /pool key/);
  assert.throws(() => fundedPositionBinding({ quoteChainId: 4663 }), /network/);
});

test('a live TSLA quote is normalized through the multiplier and the USDG market', () => {
  const reference = normalizeRobinhoodReference({ prices, assets, ticker, now: openNow });
  assert.equal(reference.status, 'live');
  assert.equal(reference.session.state, 'open');
  assert.equal(reference.quote.mid, '408.10200000');
  assert.equal(reference.mark.priceBaseUnits, '40810200000');
  assert.equal(reference.multiplier, '1.020000000000000000');
  assert.equal(reference.marketObservationAt, generatedAt);
  assert.equal(reference.ageSeconds, 0);
  assert.equal(reference.mapping, 'benchmark');
});

test('a closed market keeps the provider time but treats the last close as the observation', () => {
  const at = Date.parse('2026-12-05T13:00:00.000Z');
  const reference = normalizeRobinhoodReference({
    prices: { quotes: [{ ...prices.quotes[0], generatedAt: '2026-12-05T13:00:00.000Z' }] }, assets, ticker, now: at,
  });
  assert.equal(reference.status, 'closed');
  assert.equal(reference.session.state, 'closed');
  assert.equal(reference.session.lastCloseAt, '2026-12-04T21:00:00.000Z');
  assert.equal(reference.marketObservationAt, '2026-12-04T21:00:00.000Z');
  assert.equal(reference.provider.generatedAt, '2026-12-05T13:00:00.000Z');
  assert.ok(reference.ageSeconds > RWA_POLICY.maxAgeSeconds);
});

test('a refreshed quote on a halted asset is still halted, and a stale open feed is stale', () => {
  const halted = normalizeRobinhoodReference({
    prices: { quotes: [{ ...prices.quotes[0], isTradingHalt: true }] }, assets, ticker, now: openNow,
  });
  assert.equal(halted.status, 'halted');
  assert.equal(halted.session.state, 'halted');
  const stale = normalizeRobinhoodReference({ prices, assets, ticker, now: openNow + 600_000 });
  assert.equal(stale.status, 'stale');
  assert.equal(stale.session.state, 'open');
  assert.equal(stale.stale, true);
});

test('the deterministic policy distinguishes fresh, closed, stale and divergent inputs', () => {
  const reference = normalizeRobinhoodReference({ prices, assets, ticker, now: openNow });
  const freshQuote = quoteAt('40810200000');
  const fresh = buildRwaCheck({ reference, quote: freshQuote, now: openNow });
  assert.equal(fresh.allowed, true);
  assert.equal(fresh.verdict, 'QUOTE_ELIGIBLE');
  assert.equal(fresh.reason, null);

  const closedReference = { ...reference, status: 'closed', session: { ...reference.session, state: 'closed',
    observedAt: '2026-12-04T21:00:00.000Z', lastCloseUnix: 1796418000 },
    mark: { ...reference.mark, observedAt: 1796418000 } };
  assert.equal(buildRwaCheck({ reference: closedReference, quote: freshQuote, now: openNow }).reason, 'AFTER_HOURS_REFERENCE_UNAVAILABLE');

  const staleReference = { ...reference, status: 'stale', mark: { ...reference.mark, observedAt: Math.floor(openNow / 1000) - 600 } };
  assert.equal(buildRwaCheck({ reference: staleReference, quote: freshQuote, now: openNow }).reason, 'REFERENCE_AGE');

  const divergent = buildRwaCheck({ reference, quote: quoteAt('41626404000'), now: openNow });
  assert.equal(divergent.reason, 'MARK_DIVERGENCE');
  assert.equal(divergent.divergenceBps, '200');
  assert.equal(divergent.allowed, false);

  const controls = rwaPolicyCases({ reference, quote: freshQuote, now: openNow });
  assert.deepEqual(controls.map(({ id }) => id), ['current', 'closed', 'stale', 'halted', 'unavailable', 'fresh', 'divergent']);
  assert.equal(controls.find(({ id }) => id === 'fresh').allowed, true);
  assert.equal(controls.find(({ id }) => id === 'stale').reason, 'REFERENCE_AGE');
  assert.equal(controls.find(({ id }) => id === 'halted').reason, 'ASSET_HALTED');
  assert.equal(controls.find(({ id }) => id === 'unavailable').reason, 'REFERENCE_UNAVAILABLE');
  assert.equal(controls.find(({ id }) => id === 'divergent').reason, 'MARK_DIVERGENCE');
});

test('a missing reference or quote fails closed as unavailable', () => {
  const quote = quoteAt('40810200000');
  assert.equal(buildRwaCheck({ reference: { status: 'unavailable' }, quote, now: openNow }).reason, 'REFERENCE_UNAVAILABLE');
  const reference = normalizeRobinhoodReference({ prices, assets, ticker, now: openNow });
  assert.equal(buildRwaCheck({ reference, quote: { status: 'unavailable' }, now: openNow }).reason, 'QUOTE_UNAVAILABLE');
});

test('a weekend observation resolves to the previous Friday close', () => {
  const saturday = Date.parse('2026-12-05T13:00:00.000Z');
  const session = marketSession(saturday);
  assert.equal(session.state, 'closed');
  assert.equal(session.isTradingDay, false);
  assert.equal(session.lastCloseAt, '2026-12-04T21:00:00.000Z');
});

test('public quote sizes are bounded before a paid provider call', () => {
  assert.equal(validateQuoteSize('0.001').amountIn, 10n ** 15n);
  assert.equal(validateQuoteSize('0.000001').amountIn, 10n ** 12n);
  assert.throws(() => validateQuoteSize('0'), /between/);
  assert.throws(() => validateQuoteSize('1.000001'), /between/);
  assert.throws(() => validateQuoteSize('0.0000001'), /between/);
  assert.throws(() => validateQuoteSize('1e-3'), /decimal/);
  assert.throws(() => validateQuoteSize('0.001', { direction: 'SIDEWAYS' }), /direction/);
});

test('the quote price uses token decimals and keeps eight decimal places', () => {
  const price = quotePriceScaled({ direction: 'SELL_TSLA', amountIn: 10n ** 15n, amountOut: 133_682n,
    baseDecimals: 18, quoteDecimals: 6 });
  assert.equal(price, 13_368_200_000n);
  const reverse = quotePriceScaled({ direction: 'BUY_TSLA', amountIn: 100_000n, amountOut: 10n ** 15n,
    baseDecimals: 18, quoteDecimals: 6 });
  assert.equal(reverse, 10_000_000_000n);
});

test('after hours the funded pool uses a separate, block-timestamped token benchmark', async () => {
  const now = Date.parse('2026-12-05T19:00:00Z');
  const seconds = Math.floor(now / 1000);
  const equity = normalizeRobinhoodReference({ prices: { quotes: [{ ...prices.quotes[0], generatedAt: new Date(now).toISOString() }] }, assets, ticker, now });
  const route = { pairVerified: true, status: 'live', routing: 'CLASSIC', network: { chainId: '4663' },
    pair: 'TSLA/USDG', direction: 'SELL_BASE', price: '400', priceBaseUnits: '40000000000', block: '31',
    size: { input: '0.002 TSLA', amountIn: '2000000000000000' }, output: { amountOut: '800000' } };
  const block = { number: '0x1f', hash: '0x' + 'a'.repeat(64), timestamp: '0x' + seconds.toString(16) };
  const rpc = async (method, params) => {
    if (method === 'eth_chainId') return '0x1237';
    assert.deepEqual(params, ['0x1f', false]);
    return block;
  };
  const reference = await afterHoursReference(equity, route, { now, rpc });
  const quote = { ...quoteAt('40000000000'), size: route.size, output: route.output };
  quote.mark.observedAt = seconds;
  assert.equal(reference.session.state, 'closed');
  assert.equal(reference.mark.observedAt, seconds);
  assert.equal(reference.equityReference.observedAt, equity.marketObservationAt);
  const rwa = buildRwaCheck({ reference, quote, now });
  assert.equal(rwa.allowed, true);
  const decision = buildLiveDecision({ reference, quote, rwa, now });
  const sell = decision.candidates.find(c => c.id === 'SELL_TSLA_0.002');
  assert.equal(sell.eligible, true);
  assert.equal(independentRiskReview({ rwa, candidate: sell, models: { quorum: true } }).verdict, 'APPROVE');
  assert.equal(buildRwaCheck({ reference, quote: { ...quote, mark: { ...quote.mark, priceBaseUnits: '41000000000' } }, now }).reason, 'MARK_DIVERGENCE');
  for (const invalid of [{ pairVerified: false }, { direction: 'BUY_BASE' }, { network: { chainId: '46630' } }]) {
    assert.equal(await afterHoursReference(equity, { ...route, ...invalid }, { now, rpc }), equity);
  }
  assert.equal((await afterHoursReference({ ...equity, status: 'halted' }, route, { now, rpc })).status, 'halted');
  const stale = await afterHoursReference(equity, route, { now: now + 91_000, rpc });
  assert.equal(buildRwaCheck({ reference: stale, quote: { ...quote, mark: { ...quote.mark, observedAt: seconds + 91 } }, now: now + 91_000 }).reason, 'REFERENCE_AGE');
});
