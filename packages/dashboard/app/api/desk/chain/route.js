// Live facts the desk shows next to its simulation: the real pool the price comes from, the Hedera
// topics the agents write to, and the funded positions on the three testnets.
import { compareVenueQuotes, quoteNetworks, readSaucerswapEthQuote, readUniswapEthQuote } from '../../../../lib/venue-quotes.js';
import { assessEthUsd } from '../../../../lib/eth-usd-reference.js';
import { readEthereumPosition } from '../../../../../decision/ethereum-position.mjs';
import { ethereumMainnetRpc } from '../../../../../decision/ethereum-mainnet.mjs';
import { readTradingApiQuote, unavailableTradingQuote } from '../../../../../decision/uniswap-trading-api.mjs';
import { readKrakenTrade } from '../../../../../decision/kraken-trade.mjs';
import { assetOf } from '../../../../lib/assets.js';
import { readFundedDataSpend } from '../../../../../decision/funded-data-spend.mjs';
import { buildFundedDesk } from '../../../../../decision/funded-desk.mjs';
import { readRobinhoodNftCustody } from '../../../../../decision/uniswap-v4-position.mjs';
import { readRobinhoodPositionCached } from '../../../../../decision/robinhood-position.mjs';
import { readSaucerswapPositionCached } from '../../../../../decision/saucerswap-position.mjs';
import { readSepoliaPositionCached } from '../../../../../decision/sepolia-position.mjs';
import { readDemoPositionCached } from '../../../../../decision/hedera-demo-position.mjs';

const GECKO = 'https://api.geckoterminal.com/api/v2/networks';
const SAUCER = 'https://api.saucerswap.finance';
const SAUCER_SITE = 'https://www.saucerswap.finance';
const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1/topics';
const TOPICS = { messages: '0.0.11720942', decisions: '0.0.11720113' };
const cache = (globalThis.__makermindChain2 ??= {});

export const dynamic = 'force-dynamic';

const json = async (url, init) => { const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8000), ...init }); if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.json(); };
const settle = async (work) => { try { return await work(); } catch { return null; } };

const mainnetRpc = url => async (method, params) => {
  const { result, error } = await json(url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  if (error || result == null) throw new Error('Mainnet pool read failed');
  return result;
};
const chainName = (network) => network === 'robinhood' ? 'Robinhood Chain' : network === 'eth' ? 'Ethereum' : 'Hedera';

export async function GET(request) {
  const asset = assetOf(new URL(request.url).searchParams.get('asset'));
  const [robinhoodPosition, saucerswapPosition, sepoliaPosition, demoPosition] = await Promise.all([
    readRobinhoodPositionCached(), readSaucerswapPositionCached(), readSepoliaPositionCached(), readDemoPositionCached(),
  ]);
  const fundedDesk = buildFundedDesk({ robinhood: robinhoodPosition, saucerswap: saucerswapPosition, ethereum: sepoliaPosition, demoPosition,
    dataSpend: await readFundedDataSpend(saucerswapPosition) });
  const cached = (cache[asset.id] ??= { at: 0, body: null });
  const ethReference = (quotes, trade, route, position) => asset.id === 'eth' ? {
    ethereumPosition: position?.asOf && Date.now() - Date.parse(position.asOf.observedAt) >= 120000
      ? { ...position, status: 'stale' } : position,
    ethereumTradingQuote: route?.status === 'live' && Date.now() >= Date.parse(route.expiresAt) ? { ...route, status: 'stale' } : route,
    ethUsd: assessEthUsd(quotes, trade, process.env.MAKERMIND_ETH_USD_MAX_DIVERGENCE_BPS),
  } : {};
  if (Date.now() - cached.at < 90_000 && cached.body) {
    return Response.json({ ...cached.body, ...ethReference(cached.body.venues ?? {}, cached.body.ethUsd?.reference, cached.body.ethereumTradingQuote, cached.body.ethereumPosition), robinhoodPosition, saucerswapPosition, sepoliaPosition, fundedDesk, servedAt: new Date().toISOString(),
      source: { ...cached.body.source, status: 'cached', robinhoodPosition: { status: robinhoodPosition?.status ?? 'unavailable',
        observedAt: robinhoodPosition?.asOf?.timestamp ?? null, source: robinhoodPosition?.source ?? 'robinhood-position' } } });
  }
  const POOL = `${GECKO}/${asset.candles.network}/pools/${asset.candles.pool}`;
  // A page refresh can request the same quote concurrently. Share that API call.
  if (asset.id === 'eth' && !cached.routeRequest) {
    const marketId = 'ethereum-weth-usdc';
    cached.routeRequest = readTradingApiQuote({ marketId }).catch(error => unavailableTradingQuote(error, marketId));
  }
  const routeRequest = cached.routeRequest;
  const ethereumPosition = asset.id === 'eth' ? readEthereumPosition().catch(error => ({
    status: 'unavailable', network: { name: 'Ethereum', chainId: '1' }, error: error.message,
  })) : null;
  const kraken = asset.id === 'eth' ? settle(() => readKrakenTrade('XETHZUSD', {
    fetchImpl: (url, init) => fetch(url, { ...init, cache: 'no-store' }),
  })) : null;
  const quotes = await Promise.all(Object.entries(asset.venues).map(([id, venue]) => settle(async () => {
    const at = new Date().toISOString();
    if (venue.kind === 'saucer-stock') {
      // SaucerSwap lists stock tokens through its Stocks registry (routed by SODAX), with a live reference
      // price and a flat fee. That is the price a trader gets there. The token also has a small AMM pool.
      const [registry, pair] = await Promise.all([json(`${SAUCER_SITE}/api/stocks/registry`, { headers: { 'user-agent': 'Mozilla/5.0 MakerMind' } }), settle(() => json(`${SAUCER}/pools/${venue.pool}`))]);
      const listed = registry.assets.find((item) => item.tokenId === venue.token);
      if (!listed || !registry.tradingEnabled) throw new Error('not tradable on SaucerSwap Stocks');
      const poolLiquidity = pair ? Number(pair.lpToken.priceUsd) * Number(pair.lpTokenReserve) / 10 ** pair.lpToken.decimals : null;
      return { id, at, observedAt: at, network: quoteNetworks[id], source: 'saucerswap-stocks-registry',
        label: `${asset.symbol} on SaucerSwap Stocks, Hedera mainnet. Quoted price, ${registry.fee.bps / 100}% fee${poolLiquidity == null ? '' : `. Its own AMM pool holds $${Math.round(poolLiquidity)}`}`,
        price: Number(listed.referencePriceUsd), volume24h: null, liquidity: null, quoted: true, poolLiquidity };
    }
    if (venue.kind === 'saucer-pool') {
      const pair = await json(`${SAUCER}/v2/pools/${venue.pool}`);
      return { id, at, network: quoteNetworks[id], source: 'hedera-mainnet-rpc', label: venue.label, volume24h: null,
        ...await readSaucerswapEthQuote(pair, venue, mainnetRpc('https://mainnet.hashio.io/api')) };
    }
    const indexed = (await json(`${GECKO}/${venue.network}/pools/${venue.pool}`)).data;
    if (venue.kind === 'uniswap-v3-eth') {
      const rpc = venue.chainId === 1 ? ethereumMainnetRpc : mainnetRpc('https://rpc.mainnet.chain.robinhood.com');
      return { id, at, network: quoteNetworks[id], source: 'uniswap-v3-mainnet-rpc', label: venue.label,
        ...await readUniswapEthQuote(indexed, venue, rpc) };
    }
    const { attributes: a } = indexed;
    // Some pools list the dollar token first; take the price of the asset itself.
    const assetIsBase = !venue.symbol || a.name.trim().toUpperCase().startsWith(venue.symbol);
    return { id, at, observedAt: at, network: quoteNetworks[id], source: `geckoterminal:${assetIsBase ? 'base' : 'quote'}`,
      label: venue.label, price: Number(assetIsBase ? a.base_token_price_usd : a.quote_token_price_usd),
      volume24h: Number(a.volume_usd.h24), liquidity: Number(a.reserve_in_usd) }; })));
  // Keep the last good quote for any venue that failed this time, then judge agreement across all of them
  // against the most liquid venue. A fallback keeps its original observation time and is marked stale.
  const fresh = Object.fromEntries(quotes.filter(q => q && Number.isFinite(q.price) && q.price > 0).map(q => [q.id, q]));
  const raw = { ...(cached.body?.quotes ?? {}), ...fresh };
  for (const [id, quote] of Object.entries(raw)) {
    if (!fresh[id]) raw[id] = { ...quote, stale: true, source: `${quote.source?.replace(/:cached$/, '') ?? 'cache'}:cached`, observedAt: quote.observedAt ?? quote.at ?? cached.body?.at ?? null };
  }
  const venues = compareVenueQuotes(raw);
  const [pool, messages, decisions, position] = await Promise.all([
    settle(async () => { const { attributes: a } = (await json(POOL)).data;
      return { name: a.name, at: new Date().toISOString(), source: 'geckoterminal', volume1h: Number(a.volume_usd.h1), volume24h: Number(a.volume_usd.h24), liquidity: Number(a.reserve_in_usd), trades1h: a.transactions.h1.buys + a.transactions.h1.sells }; }),
    ...Object.values(TOPICS).map((topic) => settle(async () => { const [latest] = (await json(`${MIRROR}/${topic}/messages?order=desc&limit=1`)).messages;
      return { topic, at: latest ? Math.round(Number(latest.consensus_timestamp) * 1000) : null, source: 'hedera-mirror-node',
        count: latest?.sequence_number ?? 0, lastAt: latest ? Math.round(Number(latest.consensus_timestamp) * 1000) : null }; })),
    settle(() => readRobinhoodNftCustody(1102981n)),
  ]);
  const at = Date.now();
  const last = cached.body ?? {};
  const displayedPosition = position ?? (last.position && { ...last.position, stale: true });
  const merged = { ...ethReference(venues, await kraken, await routeRequest, await ethereumPosition), at, servedAt: new Date(at).toISOString(), pool: pool ?? last.pool ?? null, messages: messages ?? last.messages ?? null,
    decisions: decisions ?? last.decisions ?? null, position: displayedPosition ?? null, quotes: raw,
    venues: Object.keys(venues).length ? venues : null, robinhoodPosition, saucerswapPosition, sepoliaPosition, fundedDesk,
    source: {
      status: 'live', asset: asset.id, pair: asset.pair, observedAt: new Date(at).toISOString(), fetchedAt: new Date(at).toISOString(),
      networks: Object.values(raw).map(({ network }) => network).filter(Boolean).filter((value, index, list) => list.indexOf(value) === index),
      venues: Object.fromEntries(Object.entries(raw).map(([id, quote]) => [id, { network: quote.network ?? quoteNetworks[id], observedAt: quote.observedAt ?? quote.at ?? null,
        source: quote.source, stale: Boolean(quote.stale || venues[id]?.stale) }])),
      position: displayedPosition ? { network: displayedPosition.network, chainId: displayedPosition.chainId, owner: displayedPosition.owner,
        observedAt: displayedPosition.observedAt, source: displayedPosition.source, stale: Boolean(displayedPosition.stale) } : null,
      robinhoodPosition: { status: robinhoodPosition?.status ?? 'unavailable', network: 'eip155:46630', chainId: 46630,
        owner: robinhoodPosition?.owner?.observed ?? null, observedAt: robinhoodPosition?.asOf?.timestamp ?? null,
        source: robinhoodPosition?.source ?? 'robinhood-position', stale: Boolean(robinhoodPosition?.stale) },
    } };
  cached.at = at; cached.body = merged;
  if (cached.routeRequest === routeRequest) delete cached.routeRequest;
  return Response.json(merged);
}

export const assetMetadata = (id) => {
  const asset = assetOf(id);
  return { id: asset.id, symbol: asset.symbol, pair: asset.pair, name: asset.name, network: chainName(asset.candles.network) };
};
