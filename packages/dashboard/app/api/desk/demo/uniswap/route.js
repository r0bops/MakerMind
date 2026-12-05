import { readRobinhoodPosition, ROBINHOOD_POSITION } from '../../../../../../decision/robinhood-position.mjs';
import { preflightUniswapLiquidity, robinhoodTestnetRpc } from '../../../../../../decision/uniswap-v4-position.mjs';

export const dynamic = 'force-dynamic';

let pending;
let expires = 0;

async function previewCollection() {
  const { owner, tokenId } = ROBINHOOD_POSITION;
  const check = await preflightUniswapLiquidity(robinhoodTestnetRpc, {
    action: 'collect', owner, tokenId, liquidity: '0', limits: ['0', '0'], deadline: Math.floor(Date.now() / 1000) + 300,
  });
  const position = await readRobinhoodPosition({ blockTag: check.block });
  if (!check.simulated || position.asOf?.hash !== check.blockHash) throw new Error('Unverified block');
  const { fees, asOf } = position;
  return { tokenId: String(tokenId), block: asOf.block, at: asOf.timestamp,
    fees: fees.usdg && fees.tsla ? { usdg: fees.usdg.formatted, tsla: fees.tsla.formatted } : null };
}

export async function GET() {
  if (!pending || Date.now() >= expires) {
    expires = Infinity;
    pending = previewCollection().then(result => {
      expires = Date.now() + 30_000;
      return result;
    }, error => {
      expires = Date.now() + 5_000;
      throw error;
    });
  }
  try {
    return Response.json(await pending, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ error: 'The fee collection could not be verified on Robinhood testnet. Try again in a moment.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
