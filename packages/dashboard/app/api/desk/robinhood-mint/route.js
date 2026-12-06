import { robinhoodMint } from '../../../../../decision/desk-robinhood.mjs';

// Returns the unsigned transactions that open the owner's Uniswap v4 position on Robinhood Chain testnet.
export async function POST(request) {
  const options = { headers: { 'Cache-Control': 'no-store' } };
  try {
    const { owner, usd, asset } = await request.json();
    const plan = robinhoodMint({ owner, usd: BigInt(usd), asset: BigInt(asset) });
    return Response.json({ approvals: plan.approvals, mint: plan.mint, tickLower: plan.tickLower, tickUpper: plan.tickUpper }, options);
  } catch (error) {
    return Response.json({ error: error.status === 400 ? error.message : 'Could not prepare the Robinhood Chain position.' }, { ...options, status: 400 });
  }
}
