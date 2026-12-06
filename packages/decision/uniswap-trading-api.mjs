// Executable quotes from the Uniswap Trading API (trade-api.gateway.uniswap.org).
// The API covers Robinhood Chain mainnet (4663) and Ethereum Sepolia (11155111);
// it does not cover Robinhood Chain testnet (46630), where the funded v4 position
// is quoted on chain by robinhood-quote.mjs. A missing key, an HTTP error or an
// unrecognised response throws, and the caller reports the source as unavailable.
import { formatUnits, parseUnits } from 'ethers';

export const TRADING_API = 'https://trade-api.gateway.uniswap.org/v1';
export const TRADING_API_SOURCE = 'uniswap-trading-api';
const PRICE_DECIMALS = 8;
// A public read-only address. Quotes are not signed and nothing is sent from it.
const QUOTE_SWAPPER = '0x9e15a220cc2cfcfa3381c5488434291eb65eaa78';

export const TRADING_MARKETS = Object.freeze({
  'robinhood-tsla-usdg': Object.freeze({
    pair: 'TSLA/USDG', network: { name: 'Robinhood Chain', chainId: '4663' },
    base: { symbol: 'TSLA', address: '0x322F0929c4625eD5bAd873c95208D54E1c003b2d', decimals: 18 },
    quote: { symbol: 'USDG', address: '0x5fC5360D0400a0fD4f2af552ADD042D716F1d168', decimals: 6 },
    defaultSize: '0.001',
  }),
  'sepolia-weth-usdc': Object.freeze({
    pair: 'WETH/USDC', network: { name: 'Ethereum Sepolia', chainId: '11155111' },
    base: { symbol: 'WETH', address: '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14', decimals: 18 },
    quote: { symbol: 'USDC', address: '0x768f42455A2D082e23ceEf7D51E5787C82d67A39', decimals: 6 },
    defaultSize: '0.001',
  }),
});

const must = (condition, message) => { if (!condition) throw new Error(message); };
const positive = (value) => { try { return BigInt(value) > 0n ? BigInt(value) : null; } catch { return null; } };

export function tradingQuoteRequest({ market, size, direction = 'SELL_BASE', swapper = QUOTE_SWAPPER }) {
  must(['SELL_BASE', 'BUY_BASE'].includes(direction), 'Unsupported quote direction');
  must(/^\d+(?:\.\d+)?$/.test(size) && Number(size) > 0, 'Use a positive quote size');
  const [tokenIn, tokenOut] = direction === 'SELL_BASE' ? [market.base, market.quote] : [market.quote, market.base];
  // Restricting the protocols keeps the quote on pool routes, which is what a
  // pool position is compared with. The slippage matches the desk's 50 bps
  // quote policy. (routingPreference accepts only BEST_PRICE and FASTEST.)
  const chainId = market.network.chainId;
  return {
    tokenIn: tokenIn.address, tokenOut: tokenOut.address, tokenInChainId: chainId, tokenOutChainId: chainId,
    amount: parseUnits(size, tokenIn.decimals).toString(), type: 'EXACT_INPUT', swapper,
    slippageTolerance: 0.5, protocols: ['V2', 'V3', 'V4'],
  };
}

// Classic routes report quote.output.amount. UniswapX orders report the
// auction's starting output. Anything else is rejected, never guessed.
function outputAmount(quote) {
  return positive(quote?.output?.amount) ?? positive(quote?.orderInfo?.outputs?.[0]?.startAmount);
}

export function normalizeTradingQuote({ body, market, size, direction = 'SELL_BASE', now = Date.now() }) {
  const request = tradingQuoteRequest({ market, size, direction });
  const amountIn = BigInt(request.amount);
  const amountOut = outputAmount(body?.quote);
  must(amountOut, 'The Trading API response has no positive output amount');
  const [input, output] = direction === 'SELL_BASE' ? [market.base, market.quote] : [market.quote, market.base];
  const scale = 10n ** BigInt(market.base.decimals - market.quote.decimals + PRICE_DECIMALS);
  const price = direction === 'SELL_BASE' ? amountOut * scale / amountIn : amountIn * scale / amountOut;
  return {
    status: 'live', source: TRADING_API_SOURCE, venue: 'Uniswap Trading API', network: market.network, pair: market.pair,
    pairVerified: body.routing === 'CLASSIC' && String(body.quote.chainId) === market.network.chainId &&
      body.quote.input?.token?.toLowerCase() === input.address.toLowerCase() &&
      body.quote.output?.token?.toLowerCase() === output.address.toLowerCase() &&
      body.quote.input?.amount === request.amount && positive(body.quote.output?.amount) === amountOut,
    direction, routing: body.routing ?? null, requestId: body.requestId ?? null, quoteId: body.quote?.quoteId ?? null,
    size: { input: `${size} ${input.symbol}`, amountIn: amountIn.toString(), decimals: input.decimals },
    output: { token: output.symbol, amountOut: amountOut.toString(), decimals: output.decimals,
      formatted: formatUnits(amountOut, output.decimals) },
    price: formatUnits(price, PRICE_DECIMALS), priceBaseUnits: price.toString(),
    priceUnit: `${market.quote.symbol} / ${market.base.symbol}`,
    gasFeeUsd: body.quote?.gasFeeUSD ?? null, priceImpact: body.quote?.priceImpact ?? null,
    block: body.quote?.blockNumber ? String(body.quote.blockNumber) : null,
    fetchedAt: new Date(now).toISOString(),
  };
}

export async function readTradingApiQuote({ marketId = 'robinhood-tsla-usdg', size, direction = 'SELL_BASE',
  apiKey = process.env.UNISWAP_API_KEY, fetchImpl = fetch, now = Date.now(), timeoutMs = 8_000 } = {}) {
  const market = TRADING_MARKETS[marketId];
  must(market, `Unknown Trading API market ${marketId}`);
  must(apiKey, 'UNISWAP_API_KEY is not set');
  const amount = size ?? market.defaultSize;
  const response = await fetchImpl(`${TRADING_API}/quote`, {
    method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs),
    headers: { 'content-type': 'application/json', accept: 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify(tradingQuoteRequest({ market, size: amount, direction })),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(`Uniswap Trading API returned HTTP ${response.status}${body?.errorCode ? ` (${body.errorCode})` : ''}`);
  }
  return normalizeTradingQuote({ body, market, size: amount, direction, now });
}

// Gap between the API's executable price and an independent reference, in
// basis points of the reference. Both prices use eight decimals.
export function tradingQuoteGapBps({ quote, referencePriceBaseUnits }) {
  const reference = positive(referencePriceBaseUnits);
  const price = positive(quote?.priceBaseUnits);
  if (!reference || !price) return null;
  const difference = price >= reference ? price - reference : reference - price;
  return (difference * 10_000n / reference).toString();
}

// A missing key is reported as not configured, so a deployment without one does
// not show a failed source.
export const unavailableTradingQuote = (error, marketId = 'robinhood-tsla-usdg') => ({
  status: /UNISWAP_API_KEY is not set/.test(error?.message ?? '') ? 'not-configured' : 'unavailable', source: TRADING_API_SOURCE, venue: 'Uniswap Trading API',
  network: TRADING_MARKETS[marketId]?.network ?? null, pair: TRADING_MARKETS[marketId]?.pair ?? null,
  error: error?.message ?? String(error),
});
