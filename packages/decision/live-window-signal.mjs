// A read-only advisory for the mapped USDC benchmark used by the funded Hedera desk.
import assert from 'node:assert/strict';
import { verifySnapshotDigest } from './decision-snapshot.mjs';
import { marketDigest, VERIFIED_MARKET as market } from './hedera-market.mjs';
import { parsePrice } from './pool-price.mjs';
import { canonical, sha256 } from './trail.mjs';

export const LIVE_WINDOW_PRODUCT = 'hedera-usdc-benchmark-window-v1';
const SOURCE = 'https://api.kraken.com/0/public/Trades?pair=USDCUSD&count=50';
const WINDOW = market.policy.maxReferenceAgeSeconds;

export function buildWindowOffer(snapshot, observations, fetchedAt) {
  assert.ok(verifySnapshotDigest(snapshot) && snapshot.network === market.network &&
    snapshot.marketId === market.id && snapshot.marketDigest === marketDigest(market) &&
    snapshot.vault === market.vault.id && snapshot.owner === market.vault.owner,
  'Expected the funded Hedera market snapshot with its original digest');
  const quote = snapshot.quote;
  assert.ok(quote?.source === 'saucerswap-v2-quote' && quote.block?.number === snapshot.decisionBlock?.number &&
    quote.block?.hash === snapshot.decisionBlock?.hash &&
    quote.sizeBaseUnits === market.quoteSizeBaseUnits && /^\d+$/.test(quote.priceBaseUnits) && BigInt(quote.priceBaseUnits) > 0n,
  'Expected a pinned size quote for the configured testnet pool');
  assert.ok(Number.isSafeInteger(fetchedAt) && fetchedAt >= quote.observedAt &&
    Number.isSafeInteger(snapshot.expiresAt) && snapshot.expiresAt > fetchedAt, 'The input snapshot has expired or is from the future');
  assert.ok(Array.isArray(observations) && observations.length <= 50, 'Invalid Kraken trade sample');
  let previousId = 0;
  let previousTime = 0;
  const trades = [];
  for (const { id, price, observedAt } of observations) {
    assert.ok(Number.isSafeInteger(id) && id > previousId && Number.isSafeInteger(observedAt) &&
      observedAt >= previousTime && observedAt <= fetchedAt && observedAt > 0, 'Invalid Kraken trade order or time');
    parsePrice(price);
    previousId = id;
    previousTime = observedAt;
    if (observedAt >= fetchedAt - WINDOW) trades.push({ id, price, observedAt });
  }
  assert.ok(trades.length >= 2, 'Fewer than two current USDC/USD trades are available');
  const expiresAt = Math.min(snapshot.expiresAt, trades.at(-1).observedAt + WINDOW);
  assert.ok(expiresAt > fetchedAt, 'The last Kraken observation has expired');
  const signal = { sourceMode: 'live-observation', product: LIVE_WINDOW_PRODUCT, source: SOURCE,
    marketId: market.id, decisionId: snapshot.decisionId ?? null, snapshotDigest: snapshot.digest, block: snapshot.decisionBlock.number,
    quoteSizeBaseUnits: quote.sizeBaseUnits, quotePriceBaseUnits: quote.priceBaseUnits,
    limitBps: market.policy.maxDivergenceBps, windowStart: fetchedAt - WINDOW, fetchedAt, expiresAt, trades };
  return { snapshot, signal, digest: sha256(signal) };
}

export async function captureWindowOffer(snapshot) {
  const response = await fetch(SOURCE, { signal: AbortSignal.timeout(8000) });
  assert.ok(response.ok, 'Kraken trade source unavailable');
  const data = await response.json();
  assert.ok(Array.isArray(data.error) && !data.error.length && Array.isArray(data.result?.USDCUSD), 'Missing Kraken USDC/USD trades');
  const observations = data.result.USDCUSD.map(([price, , timestamp, , , , id]) => ({ id, price, observedAt: Math.floor(timestamp) }));
  return buildWindowOffer(snapshot, observations, Math.floor(Date.now() / 1000));
}

export function windowRiskEffect(signal, asOf) {
  assert.ok(Number.isSafeInteger(asOf) && asOf >= signal.fetchedAt, 'Observation time precedes the signal');
  const quote = BigInt(signal.quotePriceBaseUnits);
  let worst = null;
  for (const trade of signal.trades) {
    const price = parsePrice(trade.price);
    const diff = price > quote ? price - quote : quote - price;
    if (!worst || diff * worst.price > worst.diff * price) worst = { diff, price, id: trade.id };
  }
  const state = asOf >= signal.expiresAt ? 'EXPIRED' :
    worst.diff * 10000n > worst.price * BigInt(signal.limitBps) ? 'DIVERGENT' : 'WITHIN_BAND';
  return { check: 'size-quote-vs-sampled-benchmark-trades', withoutSignal: 'NO_WINDOW',
    withSignal: state, worstTradeId: worst.id, worstDivergenceBps: String(worst.diff * 10000n / worst.price),
    asOf, executionEligible: false, reason: 'MAPPED_TEST_TOKEN_BENCHMARK' };
}

export function liveWindowProduct(offer) {
  const rebuilt = buildWindowOffer(offer.snapshot, offer.signal.trades, offer.signal.fetchedAt);
  assert.equal(canonical(rebuilt), canonical(offer), 'Live offer differs from its snapshot or samples');
  const path = '/signals/usdc-window/' + offer.digest;
  return { id: LIVE_WINDOW_PRODUCT, description: 'Current USDC/USD trade window for a Hedera testnet size quote',
    resources: new Map([[path, offer.signal], [path + '/last-trade', { sourceMode: 'live-observation', source: SOURCE,
      trade: offer.signal.trades.at(-1), expiresAt: offer.signal.expiresAt }]]), replay: windowRiskEffect,
    requireCurrent(now = Math.floor(Date.now() / 1000)) {
      assert.ok(now >= offer.signal.fetchedAt && now < offer.signal.expiresAt, 'The live signal is outside its purchase window');
    } };
}
