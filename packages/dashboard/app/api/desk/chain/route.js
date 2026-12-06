// Live facts the desk shows next to its simulation: the real pool the price comes from, the Hedera
// topics the agents write to, and the funded positions on the three testnets.
import { assetOf } from '../../../../lib/assets.js';
import { readFundedDataSpend } from '../../../../../decision/funded-data-spend.mjs';
import { buildFundedDesk } from '../../../../../decision/funded-desk.mjs';
import { readRobinhoodPositionCached } from '../../../../../decision/robinhood-position.mjs';
import { readSaucerswapPositionCached } from '../../../../../decision/saucerswap-position.mjs';
import { readSepoliaPositionCached } from '../../../../../decision/sepolia-position.mjs';
import { readDemoPositionCached } from '../../../../../decision/hedera-demo-position.mjs';

const GECKO = 'https://api.geckoterminal.com/api/v2/networks';
const SAUCER = 'https://api.saucerswap.finance';
const SAUCER_SITE = 'https://www.saucerswap.finance';
const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1/topics';
const TOPICS = { messages: '0.0.11720942', decisions: '0.0.11720113' };
const RHC_RPC = process.env.MAKERMIND_RHC_RPC_URL ?? 'https://rpc.testnet.chain.robinhood.com';
const POSITION_MANAGER = '0x58daec3116aae6d93017baaea7749052e8a04fa7';
const POSITION_ID = 1102981n;
const RHC_OWNER = '0x8eed9b6fbe43e34a683fb467ffbb7e6f82dbc4cb';
const cache = (globalThis.__makermindChain2 ??= {});

export const dynamic = 'force-dynamic';

const json = async (url, init) => { const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8000), ...init }); if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.json(); };
const settle = async (work) => { try { return await work(); } catch { return null; } };
const QUOTE_NETWORK = { saucerswap: 'hedera:mainnet', robinhood: 'eip155:46630', uniswap: 'eip155:1' };
const chainName = (network) => network === 'robinhood' ? 'Robinhood Chain' : network === 'eth' ? 'Ethereum' : 'Hedera';

export async function GET(request) {
  const asset = assetOf(new URL(request.url).searchParams.get('asset'));
  const [robinhoodPosition, saucerswapPosition, sepoliaPosition, demoPosition] = await Promise.all([
    readRobinhoodPositionCached(), readSaucerswapPositionCached(), readSepoliaPositionCached(), readDemoPositionCached(),
  ]);
  const fundedDesk = buildFundedDesk({ robinhood: robinhoodPosition, saucerswap: saucerswapPosition, ethereum: sepoliaPosition, demoPosition,
    dataSpend: await readFundedDataSpend(saucerswapPosition) });
  const cached = (cache[asset.id] ??= { at: 0, body: null });
  if (Date.now() - cached.at < 90_000 && cached.body) {
    return Response.json({ ...cached.body, robinhoodPosition, saucerswapPosition, sepoliaPosition, fundedDesk, servedAt: new Date().toISOString(),
      source: { ...cached.body.source, status: 'cached', robinhoodPosition: { status: robinhoodPosition?.status ?? 'unavailable',
        observedAt: robinhoodPosition?.asOf?.timestamp ?? null, source: robinhoodPosition?.source ?? 'robinhood-position' } } });
  }
  const POOL = `${GECKO}/${asset.candles.network}/pools/${asset.candles.pool}`;
  const quotes = await Promise.all(Object.entries(asset.venues).map(([id, venue]) => settle(async () => {
    const at = new Date().toISOString();
    if (venue.kind === 'saucer-stock') {
      // SaucerSwap lists stock tokens through its Stocks registry (routed by SODAX), with a live reference
      // price and a flat fee. That is the price a trader gets there. The token also has a small AMM pool.
      const [registry, pair] = await Promise.all([json(`${SAUCER_SITE}/api/stocks/registry`, { headers: { 'user-agent': 'Mozilla/5.0 MakerMind' } }), settle(() => json(`${SAUCER}/pools/${venue.pool}`))]);
      const listed = registry.assets.find((item) => item.tokenId === venue.token);
      if (!listed || !registry.tradingEnabled) throw new Error('not tradable on SaucerSwap Stocks');
      const poolLiquidity = pair ? Number(pair.lpToken.priceUsd) * Number(pair.lpTokenReserve) / 10 ** pair.lpToken.decimals : null;
      return { id, at, observedAt: at, network: QUOTE_NETWORK[id], source: 'saucerswap-stocks-registry',
        label: `${asset.symbol} on SaucerSwap Stocks, Hedera mainnet. Quoted price, ${registry.fee.bps / 100}% fee${poolLiquidity == null ? '' : `. Its own AMM pool holds $${Math.round(poolLiquidity)}`}`,
        price: Number(listed.referencePriceUsd), volume24h: null, liquidity: null, quoted: true, poolLiquidity };
    }
    if (venue.kind === 'saucer-pool') {
      const [token, pair] = await Promise.all([json(`${SAUCER}/tokens/${venue.token}`), json(`${SAUCER}/v2/pools/${venue.pool}`)]);
      const side = (which, amount) => Number(amount) / 10 ** which.decimals * Number(which.priceUsd ?? 0);
      return { id, at, observedAt: at, network: QUOTE_NETWORK[id], source: 'saucerswap-v2-api',
        label: venue.label, price: Number(token.priceUsd), volume24h: null, liquidity: side(pair.tokenA, pair.amountA) + side(pair.tokenB, pair.amountB) };
    }
    const { attributes: a } = (await json(`${GECKO}/${venue.network}/pools/${venue.pool}`)).data;
    // Some pools list the dollar token first; take the price of the asset itself.
    const assetIsBase = !venue.symbol || a.name.trim().toUpperCase().startsWith(venue.symbol);
    return { id, at, observedAt: at, network: QUOTE_NETWORK[id], source: `geckoterminal:${assetIsBase ? 'base' : 'quote'}`,
      label: venue.label, price: Number(assetIsBase ? a.base_token_price_usd : a.quote_token_price_usd),
      volume24h: Number(a.volume_usd.h24), liquidity: Number(a.reserve_in_usd) }; })));
  // Keep the last good quote for any venue that failed this time, then judge agreement across all of them
  // against the most liquid venue. A fallback keeps its original observation time and is marked stale.
  const raw = { ...(cached.body?.quotes ?? {}), ...Object.fromEntries(quotes.filter(Boolean).map((quote) => [quote.id, quote])) };
  for (const [id, quote] of Object.entries(raw)) {
    if (!quotes.find((item) => item?.id === id)) raw[id] = { ...quote, stale: true, source: `${quote.source ?? 'cache'}:cached`, observedAt: quote.observedAt ?? quote.at ?? cached.body?.at ?? null };
  }
  const live = Object.values(raw);
  const reference = live.length ? live.reduce((best, quote) => (quote.liquidity ?? 0) > (best.liquidity ?? 0) ? quote : best) : null;
  const venues = Object.fromEntries(live.map((quote) => { const gap = quote.price / reference.price - 1;
    // A pool is treated as stale when it has not traded in a day, or holds too little to trade against.
    const thin = !quote.quoted && (quote.volume24h === 0 || quote.liquidity < 1000);
    return [quote.id, { ...quote, gap, stale: Boolean(quote.stale || thin), reference: quote.id === reference.id, inSync: Math.abs(gap) <= 0.01 && !thin }]; }));
  const [pool, messages, decisions, position] = await Promise.all([
    settle(async () => { const { attributes: a } = (await json(POOL)).data;
      return { name: a.name, at: new Date().toISOString(), source: 'geckoterminal', volume1h: Number(a.volume_usd.h1), volume24h: Number(a.volume_usd.h24), liquidity: Number(a.reserve_in_usd), trades1h: a.transactions.h1.buys + a.transactions.h1.sells }; }),
    ...Object.values(TOPICS).map((topic) => settle(async () => { const [latest] = (await json(`${MIRROR}/${topic}/messages?order=desc&limit=1`)).messages;
      return { topic, at: latest ? Math.round(Number(latest.consensus_timestamp) * 1000) : null, source: 'hedera-mirror-node',
        count: latest?.sequence_number ?? 0, lastAt: latest ? Math.round(Number(latest.consensus_timestamp) * 1000) : null }; })),
    settle(async () => { const data = `0x1efeed33${POSITION_ID.toString(16).padStart(64, '0')}`;       // getPositionLiquidity(uint256)
      const { result } = await json(RHC_RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: POSITION_MANAGER, data }, 'latest'] }) });
      return { id: POSITION_ID.toString(), network: 'eip155:46630', chainId: 46630, owner: RHC_OWNER, source: 'robinhood-testnet-rpc',
        observedAt: new Date().toISOString(), liquidity: BigInt(result).toString(), open: BigInt(result) > 0n }; }),
  ]);
  const at = Date.now();
  const last = cached.body ?? {};
  const merged = { at, servedAt: new Date(at).toISOString(), pool: pool ?? last.pool ?? null, messages: messages ?? last.messages ?? null,
    decisions: decisions ?? last.decisions ?? null, position: position ?? last.position ?? null, quotes: raw,
    venues: Object.keys(venues).length ? venues : null, robinhoodPosition, saucerswapPosition, sepoliaPosition, fundedDesk,
    source: {
      status: 'live', asset: asset.id, pair: asset.pair, observedAt: new Date(at).toISOString(), fetchedAt: new Date(at).toISOString(),
      networks: Object.values(raw).map(({ network }) => network).filter(Boolean).filter((value, index, list) => list.indexOf(value) === index),
      venues: Object.fromEntries(Object.entries(raw).map(([id, quote]) => [id, { network: quote.network ?? QUOTE_NETWORK[id], observedAt: quote.observedAt ?? quote.at ?? null,
        source: quote.source, stale: Boolean(quote.stale || venues[id]?.stale) }])),
      position: position ? { network: 'eip155:46630', chainId: 46630, owner: RHC_OWNER, observedAt: position.observedAt, source: position.source } : null,
      robinhoodPosition: { status: robinhoodPosition?.status ?? 'unavailable', network: 'eip155:46630', chainId: 46630,
        owner: robinhoodPosition?.owner?.observed ?? RHC_OWNER, observedAt: robinhoodPosition?.asOf?.timestamp ?? null,
        source: robinhoodPosition?.source ?? 'robinhood-position', stale: Boolean(robinhoodPosition?.stale) },
    } };
  cached.at = at; cached.body = merged;
  return Response.json(merged);
}

export const assetMetadata = (id) => {
  const asset = assetOf(id);
  return { id: asset.id, symbol: asset.symbol, pair: asset.pair, name: asset.name, network: chainName(asset.candles.network) };
};
