// Live facts the desk shows next to its simulation: the real pool the price comes from, the Hedera
// topics the agents write to, and MakerMind's own position on Robinhood Chain testnet.
import { assetOf } from '../../../../lib/assets.js';

const GECKO = 'https://api.geckoterminal.com/api/v2/networks';
const SAUCER = 'https://api.saucerswap.finance';
const SAUCER_SITE = 'https://www.saucerswap.finance';
const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1/topics';
const TOPICS = { messages: '0.0.11720942', decisions: '0.0.11720113' };
const RHC_RPC = process.env.MAKERMIND_RHC_RPC_URL ?? 'https://rpc.testnet.chain.robinhood.com';
const POSITION_MANAGER = '0x58daec3116aae6d93017baaea7749052e8a04fa7';
const POSITION_ID = 1102981n;
const cache = (globalThis.__makermindChain2 ??= {});

export const dynamic = 'force-dynamic';

const json = async (url, init) => { const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8000), ...init }); if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.json(); };
const settle = async (work) => { try { return await work(); } catch { return null; } };

export async function GET(request) {
  const asset = assetOf(new URL(request.url).searchParams.get('asset'));
  const cached = (cache[asset.id] ??= { at: 0, body: null });
  if (Date.now() - cached.at < 90_000 && cached.body) return Response.json(cached.body);
  const POOL = `${GECKO}/${asset.candles.network}/pools/${asset.candles.pool}`;
  const quotes = await Promise.all(Object.entries(asset.venues).map(([id, venue]) => settle(async () => {
    if (venue.kind === 'saucer-stock') {
      // SaucerSwap lists stock tokens through its Stocks registry (routed by SODAX), with a live reference
      // price and a flat fee. That is the price a trader gets there. The token also has a small AMM pool.
      const [registry, pair] = await Promise.all([json(`${SAUCER_SITE}/api/stocks/registry`, { headers: { 'user-agent': 'Mozilla/5.0 MakerMind' } }), settle(() => json(`${SAUCER}/pools/${venue.pool}`))]);
      const listed = registry.assets.find((item) => item.tokenId === venue.token);
      if (!listed || !registry.tradingEnabled) throw new Error('not tradable on SaucerSwap Stocks');
      const poolLiquidity = pair ? Number(pair.lpToken.priceUsd) * Number(pair.lpTokenReserve) / 10 ** pair.lpToken.decimals : null;
      return { id, label: `${asset.symbol} on SaucerSwap Stocks, Hedera mainnet. Quoted price, ${registry.fee.bps / 100}% fee${poolLiquidity == null ? '' : `. Its own AMM pool holds $${Math.round(poolLiquidity)}`}`,
        price: Number(listed.referencePriceUsd), volume24h: null, liquidity: null, quoted: true, poolLiquidity };
    }
    if (venue.kind === 'saucer-pool') {
      const [token, pair] = await Promise.all([json(`${SAUCER}/tokens/${venue.token}`), json(`${SAUCER}/v2/pools/${venue.pool}`)]);
      const side = (which, amount) => Number(amount) / 10 ** which.decimals * Number(which.priceUsd ?? 0);
      return { id, label: venue.label, price: Number(token.priceUsd), volume24h: null, liquidity: side(pair.tokenA, pair.amountA) + side(pair.tokenB, pair.amountB) };
    }
    const { attributes: a } = (await json(`${GECKO}/${venue.network}/pools/${venue.pool}`)).data;
    // Some pools list the dollar token first; take the price of the asset itself.
    const assetIsBase = !venue.symbol || a.name.trim().toUpperCase().startsWith(venue.symbol);
    return { id, label: venue.label, price: Number(assetIsBase ? a.base_token_price_usd : a.quote_token_price_usd), volume24h: Number(a.volume_usd.h24), liquidity: Number(a.reserve_in_usd) }; })));
  // Keep the last good quote for any venue that failed this time, then judge agreement across all of them
  // against the most liquid venue.
  const raw = { ...(cached.body?.quotes ?? {}), ...Object.fromEntries(quotes.filter(Boolean).map((quote) => [quote.id, quote])) };
  const live = Object.values(raw);
  const reference = live.length ? live.reduce((best, quote) => (quote.liquidity ?? 0) > (best.liquidity ?? 0) ? quote : best) : null;
  const venues = Object.fromEntries(live.map((quote) => { const gap = quote.price / reference.price - 1;
    // A pool is treated as stale when it has not traded in a day, or holds too little to trade against.
    const stale = !quote.quoted && (quote.volume24h === 0 || quote.liquidity < 1000);
    return [quote.id, { ...quote, gap, stale, reference: quote.id === reference.id, inSync: Math.abs(gap) <= 0.01 && !stale }]; }));
  const [pool, messages, decisions, position] = await Promise.all([
    settle(async () => { const { attributes: a } = (await json(POOL)).data;
      return { name: a.name, volume1h: Number(a.volume_usd.h1), volume24h: Number(a.volume_usd.h24), liquidity: Number(a.reserve_in_usd), trades1h: a.transactions.h1.buys + a.transactions.h1.sells }; }),
    ...Object.values(TOPICS).map((topic) => settle(async () => { const [latest] = (await json(`${MIRROR}/${topic}/messages?order=desc&limit=1`)).messages;
      return { topic, count: latest?.sequence_number ?? 0, lastAt: latest ? Math.round(Number(latest.consensus_timestamp) * 1000) : null }; })),
    settle(async () => { const data = `0x1efeed33${POSITION_ID.toString(16).padStart(64, '0')}`;       // getPositionLiquidity(uint256)
      const { result } = await json(RHC_RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: POSITION_MANAGER, data }, 'latest'] }) });
      return { id: POSITION_ID.toString(), liquidity: BigInt(result).toString(), open: BigInt(result) > 0n }; }),
  ]);
  const last = cached.body ?? {};
  cached.at = Date.now(); cached.body = { at: Date.now(), pool: pool ?? last.pool ?? null, messages: messages ?? last.messages ?? null, decisions: decisions ?? last.decisions ?? null, position: position ?? last.position ?? null,
    quotes: raw, venues: Object.keys(venues).length ? venues : null };
  return Response.json(cached.body);
}
