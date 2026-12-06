import { validatePriceMark } from '../../decision/price-mark.mjs';
import { ASSETS } from './assets.js';
import { quoteNetworks } from './venue-quotes.js';

const maxAgeSeconds = 120;

export function assessEthUsd(quotes, trade, configuredBps, now = Date.now()) {
  const assessmentAt = Math.floor(now / 1000);
  const limit = /^\d+$/.test(configuredBps ?? '') ? Number(configuredBps) : NaN;
  const maxDivergenceBps = Number.isSafeInteger(limit) && limit <= 10000 ? limit : null;
  const reference = trade?.snapshot?.startsWith('kraken:XETHZUSD:trade:') && trade.observationKind === 'provider-timestamp'
    ? { ...trade, source: 'kraken:ETH/USD', decimals: 8 } : null;
  const checks = {};
  for (const [id, venue] of Object.entries(ASSETS.eth.venues)) {
    const quote = quotes[id];
    if (!quote || quote.network !== quoteNetworks[id] || quote.contract !== (venue.contract ?? venue.pool) ||
        !/^0x[0-9a-f]{64}$/i.test(quote.blockHash ?? '') || quote.stale) {
      checks[id] = { valid: false, reason: 'NO_CURRENT_POOL_MARK' };
      continue;
    }
    if (maxDivergenceBps == null) {
      checks[id] = { valid: false, reason: 'DIVERGENCE_LIMIT_UNCONFIGURED' };
      continue;
    }
    const mark = { source: quote.priceSource, snapshot: quote.blockHash, decimals: 8,
      priceBaseUnits: quote.priceBaseUnits, observedAt: Math.floor(Date.parse(quote.observedAt) / 1000) };
    checks[id] = { ...validatePriceMark({ mark, reference, decisionAt: assessmentAt,
      policy: { source: quote.priceSource, decimals: 8, maxAgeSeconds, maxDivergenceBps } }), mark };
  }
  return { pair: 'ETH/USD', reference, assessmentAt, maxAgeSeconds, maxDivergenceBps, checks };
}
