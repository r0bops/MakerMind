import { toQuantity } from 'ethers';
import { readRobinhoodPosition, ROBINHOOD_POSITION } from '../../../../../../decision/robinhood-position.mjs';
import { formatRaw } from '../../../../../../decision/uniswap-math.mjs';
import { sdkPositionAmounts } from '../../../../../../decision/uniswap-sdk.mjs';
import { preflightUniswapLiquidity, robinhoodTestnetRpc } from '../../../../../../decision/uniswap-v4-position.mjs';

export const dynamic = 'force-dynamic';

const previews = new Map();
const headers = { 'Cache-Control': 'no-store' };

async function preview(action) {
  const { owner, tokenId } = ROBINHOOD_POSITION;
  const position = await readRobinhoodPosition();
  const { asOf, fees } = position;
  let liquidity = 0n;
  let limits = [0n, 0n];
  if (action !== 'collect') {
    const { tickLower, tickUpper } = position.position;
    liquidity = BigInt(position.position.liquidity) / 10n;
    const increase = action === 'increase';
    const amounts = sdkPositionAmounts(liquidity, position.pool.sqrtPriceX96, tickLower, tickUpper, { roundUp: increase });
    // Add 0.5% to maximum inputs, or subtract 0.5% from minimum outputs.
    limits = [amounts.amount0, amounts.amount1].map(value => increase ? (value * 1005n + 999n) / 1000n : value * 995n / 1000n);
  }
  const check = await preflightUniswapLiquidity(robinhoodTestnetRpc, {
    action, owner, tokenId, liquidity, limits, deadline: Math.floor(Date.now() / 1000) + 300,
  }, toQuantity(BigInt(asOf.block)));
  if (check.blockHash !== asOf.hash) throw new Error('Unverified block');
  const result = { tokenId: String(tokenId), block: asOf.block, at: asOf.timestamp, action, simulated: check.simulated, blockers: check.blockers };
  if (action === 'collect') {
    if (!check.simulated) throw new Error('Unverified collection');
    return { ...result, fees: fees.usdg && fees.tsla ? { usdg: fees.usdg.formatted, tsla: fees.tsla.formatted } : null };
  }
  return { ...result, limits: { usdg: formatRaw(limits[0], 6), tsla: formatRaw(limits[1], 18) } };
}

export async function GET(request) {
  const action = new URL(request.url).searchParams.get('action') ?? 'collect';
  if (!['collect', 'increase', 'decrease'].includes(action)) return Response.json({ error: 'Unknown position action' }, { status: 400, headers });
  let entry = previews.get(action);
  if (!entry || Date.now() >= entry.expires) {
    entry = { expires: Infinity, pending: preview(action) };
    previews.set(action, entry);
    entry.pending.then(() => { entry.expires = Date.now() + 30_000; }, () => { entry.expires = Date.now() + 5_000; });
  }
  try {
    return Response.json(await entry.pending, { headers });
  } catch {
    return Response.json({ error: 'The position preview could not be verified on Robinhood testnet. Try again in a moment.' }, { status: 503, headers });
  }
}
