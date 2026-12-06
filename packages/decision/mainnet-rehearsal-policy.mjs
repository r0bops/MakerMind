import assert from 'node:assert/strict';
import { validatePriceMark } from './price-mark.mjs';
import { PRICE_SCALE, quotePerBaseScaled } from './uniswap-math.mjs';

// Limits selected for the unsigned two-venue rehearsal, in millionths of USD.
export const rehearsalPolicy = Object.freeze({
  venueUsdMicros: '25000000',
  moveUsdMicros: '5000000',
  maxDivergenceBps: 50,
  maxAgeSeconds: 120,
});

export function checkReference(market, eth, usdc, now = Date.now) {
  const decisionAt = Math.floor(now() / 1000);
  for (const [trade, pair] of [
    [eth, 'XETHZUSD'],
    [usdc, 'USDCUSD'],
  ]) {
    assert(
      trade?.snapshot?.startsWith('kraken:' + pair + ':trade:') &&
        trade.observationKind === 'provider-timestamp' &&
        /^[1-9]\d*$/.test(trade.priceBaseUnits) &&
        Number.isSafeInteger(trade.observedAt) &&
        trade.observedAt <= decisionAt &&
        decisionAt - trade.observedAt <= rehearsalPolicy.maxAgeSeconds,
      'Stale or missing independent ' + pair + ' trade'
    );
  }
  const poolMark = quotePerBaseScaled({
    sqrtPriceX96: market.sqrtPriceX96,
    quoteDecimals: market.decimals[0],
    baseDecimals: market.decimals[1],
  });
  const mark = {
    source: market.pool,
    snapshot: market.head.hash,
    observedAt: Number(BigInt(market.head.timestamp)),
    decimals: 8,
    priceBaseUnits: String((poolMark * BigInt(usdc.priceBaseUnits)) / PRICE_SCALE),
  };
  const verdict = validatePriceMark({
    mark,
    reference: { ...eth, source: 'Kraken', decimals: 8 },
    decisionAt,
    policy: { ...rehearsalPolicy, source: market.pool, decimals: 8 },
  });
  const gap =
    verdict.divergenceBps === undefined
      ? ''
      : ' (' + verdict.divergenceBps + ' bps, limit ' + rehearsalPolicy.maxDivergenceBps + ')';
  assert(verdict.valid, 'Unqualified mainnet price on chain ' + market.chainId + ': ' + verdict.reason + gap);
  return verdict;
}
export function valueUsdMicros(amounts, market, eth, usdc) {
  return amounts.reduce((total, n, i) => {
    const divisor = 100n * 10n ** BigInt(market.decimals[i]);
    return total + (BigInt(n) * BigInt((i ? eth : usdc).priceBaseUnits) + divisor - 1n) / divisor;
  }, 0n);
}
