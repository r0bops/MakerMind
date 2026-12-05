// Print an executable Uniswap Trading API quote for one of the desk's markets.
//   UNISWAP_API_KEY=... node packages/decision/reproduce-trading-api-quote.mjs [market] [size]
// Markets: robinhood-tsla-usdg (default), sepolia-weth-usdc.
import { TRADING_MARKETS, readTradingApiQuote, tradingQuoteGapBps } from './uniswap-trading-api.mjs';
import { readRobinhoodReference } from './rwa-reference.mjs';

const [marketId = 'robinhood-tsla-usdg', size] = process.argv.slice(2);
if (!TRADING_MARKETS[marketId]) {
  console.error(`Unknown market. Use one of: ${Object.keys(TRADING_MARKETS).join(', ')}`);
  process.exit(1);
}
try {
  const quote = await readTradingApiQuote({ marketId, size });
  const report = { quote };
  if (marketId === 'robinhood-tsla-usdg') {
    const reference = await readRobinhoodReference().catch((error) => ({ status: 'unavailable', error: error.message }));
    report.reference = reference?.mark
      ? { source: reference.mark.source, price: reference.quote?.mid, session: reference.session?.label }
      : reference;
    report.gapBps = tradingQuoteGapBps({ quote, referencePriceBaseUnits: reference?.mark?.priceBaseUnits });
  }
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
