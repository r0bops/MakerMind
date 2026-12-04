// Live facts the desk shows next to its simulation: the real pool the price comes from, the Hedera
// topics the agents write to, and MakerMind's own position on Robinhood Chain testnet.
const POOL = 'https://api.geckoterminal.com/api/v2/networks/robinhood/pools/0xd4eb21209c4d6093f80b5b84f5c45cc093ea14a3';
// The same asset on each venue's mainnet. Prices are compared to show whether the venues agree.
const GECKO = 'https://api.geckoterminal.com/api/v2/networks';
const VENUE_POOLS = {
  saucerswap: { network: 'hedera-hashgraph', address: '0x263ab64aaa9b7b8e942cd446f7abd6cae71b3442', label: 'NVDA / WHBAR on SaucerSwap, Hedera mainnet' },
  robinhood: { network: 'robinhood', address: '0xd4eb21209c4d6093f80b5b84f5c45cc093ea14a3', label: 'NVDA / USDG on Uniswap v3, Robinhood Chain' },
  uniswap: { network: 'eth', address: '0xa9a6651fba74df1aab94065ffaabe750d6ed835b94a9e28925ec79beec2d5f73', label: 'NVDAon / USDC on Uniswap v4, Ethereum mainnet' },
};
const SAUCER = 'https://api.saucerswap.finance';
const SAUCER_SITE = 'https://www.saucerswap.finance';
const SAUCER_NVDA = { token: '0.0.10839711', pool: 2795 };
const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1/topics';
const TOPICS = { messages: '0.0.11720942', decisions: '0.0.11720113' };
const RHC_RPC = process.env.MAKERMIND_RHC_RPC_URL ?? 'https://rpc.testnet.chain.robinhood.com';
const POSITION_MANAGER = '0x58daec3116aae6d93017baaea7749052e8a04fa7';
const POSITION_ID = 1102981n;
const cached = (globalThis.__makermindChain ??= { at: 0, body: null });

export const dynamic = 'force-dynamic';

const json = async (url, init) => { const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8000), ...init }); if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.json(); };
const settle = async (work) => { try { return await work(); } catch { return null; } };

export async function GET() {
  if (Date.now() - cached.at < 90_000 && cached.body) return Response.json(cached.body);
  const quotes = await Promise.all(Object.entries(VENUE_POOLS).map(([id, pool]) => settle(async () => {
    if (id === 'saucerswap') {
      // SaucerSwap lists stock tokens through its Stocks registry (routed by SODAX), with a live reference
      // price and a flat fee. That is the price a trader gets there. The token also has a small AMM pool.
      const [registry, pair] = await Promise.all([json(`${SAUCER_SITE}/api/stocks/registry`, { headers: { 'user-agent': 'Mozilla/5.0 MakerMind' } }), settle(() => json(`${SAUCER}/pools/${SAUCER_NVDA.pool}`))]);
      const asset = registry.assets.find((item) => item.tokenId === SAUCER_NVDA.token);
      if (!asset || !registry.tradingEnabled) throw new Error('NVDA is not tradable on SaucerSwap Stocks');
      const poolLiquidity = pair ? Number(pair.lpToken.priceUsd) * Number(pair.lpTokenReserve) / 10 ** pair.lpToken.decimals : null;
      return { id, label: `NVDA on SaucerSwap Stocks, Hedera mainnet. Quoted price, ${registry.fee.bps / 100}% fee${poolLiquidity == null ? '' : `. Its own AMM pool holds $${Math.round(poolLiquidity)}`}`,
        price: Number(asset.referencePriceUsd), volume24h: null, liquidity: null, quoted: true, poolLiquidity, updatedAt: asset.referenceUpdatedAt };
    }
    const { attributes: a } = (await json(`${GECKO}/${pool.network}/pools/${pool.address}`)).data;
    return { id, label: pool.label, price: Number(a.base_token_price_usd), volume24h: Number(a.volume_usd.h24), liquidity: Number(a.reserve_in_usd) }; })));
  const live = quotes.filter(Boolean);
  // Agreement is judged against the most liquid venue.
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
    venues: Object.keys(venues).length ? { ...(last.venues ?? {}), ...venues } : last.venues ?? null };
  return Response.json(cached.body);
}
