// Live facts the desk shows next to its simulation: the real pool the price comes from, the Hedera
// topics the agents write to, and MakerMind's own position on Robinhood Chain testnet.
const POOL = 'https://api.geckoterminal.com/api/v2/networks/robinhood/pools/0xd4eb21209c4d6093f80b5b84f5c45cc093ea14a3';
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
  if (Date.now() - cached.at < 60_000 && cached.body) return Response.json(cached.body);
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
  cached.at = Date.now(); cached.body = { at: Date.now(), pool: pool ?? last.pool ?? null, messages: messages ?? last.messages ?? null, decisions: decisions ?? last.decisions ?? null, position: position ?? last.position ?? null };
  return Response.json(cached.body);
}
