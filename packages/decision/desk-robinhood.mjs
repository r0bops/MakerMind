// The Robinhood Chain share of a new desk: test tokens from the faucet, and a Uniswap v4 position the owner's wallet mints.
// The mint is built with the Uniswap v4 SDK's position planner, as on the desk's execution path.
import { createRequire } from 'node:module';
import { Contract, Interface, JsonRpcProvider, Wallet, ZeroAddress, getAddress, parseEther } from 'ethers';
import { CAPITAL_TOKEN } from './desk-capital.mjs';
import { sdkMintCalldata } from './uniswap-sdk.mjs';

const { robinhood } = CAPITAL_TOKEN;
const load = createRequire(import.meta.url);
const UNIT = 10 ** CAPITAL_TOKEN.decimals;
const MAX160 = 2n ** 160n - 1n;
const erc20 = new Interface(['function approve(address,uint256) returns (bool)']);
const permit2 = new Interface(['function approve(address token,address spender,uint160 amount,uint48 expiration)']);
function reject(message, status) { throw Object.assign(new Error(message), { status }); }
const provider = (env) => new JsonRpcProvider(env.MAKERMIND_RHC_RPC_URL || robinhood.rpc, robinhood.chainId, { staticNetwork: true });

/** The transactions that open a ±`halfWidth` position for those amounts: two token approvals, two Permit2 approvals and the mint. */
export function robinhoodMint({ owner, usd, asset, halfWidth = 0.03, now = Math.floor(Date.now() / 1000) }) {
  const wallet = getAddress(owner);
  const amounts = { [robinhood.usd]: BigInt(usd), [robinhood.asset]: BigInt(asset) };
  if (amounts[robinhood.usd] <= 0n || amounts[robinhood.asset] <= 0n) reject('Both tokens are needed to open the position.', 400);
  const { TickMath, maxLiquidityForAmounts } = load('@uniswap/v3-sdk');
  const JSBI = load('jsbi');
  const centre = Math.round(robinhood.tick / robinhood.tickSpacing) * robinhood.tickSpacing;
  const width = Math.max(robinhood.tickSpacing, Math.round(Math.log(1 + halfWidth) / Math.log(1.0001) / robinhood.tickSpacing) * robinhood.tickSpacing);
  const [tickLower, tickUpper] = [centre - width, centre + width];
  const caps = [amounts[robinhood.currency0], amounts[robinhood.currency1]];
  const liquidity = maxLiquidityForAmounts(JSBI.BigInt(robinhood.sqrtPriceX96), TickMath.getSqrtRatioAtTick(tickLower), TickMath.getSqrtRatioAtTick(tickUpper),
    JSBI.BigInt(caps[0].toString()), JSBI.BigInt(caps[1].toString()), true).toString();
  const deadline = now + 1200;
  const data = sdkMintCalldata({ chainId: robinhood.chainId, key: [robinhood.currency0, robinhood.currency1, robinhood.fee, robinhood.tickSpacing, ZeroAddress],
    decimals: [CAPITAL_TOKEN.decimals, CAPITAL_TOKEN.decimals], owner: wallet, tickLower, tickUpper, liquidity, caps, deadline });
  const approvals = [robinhood.currency0, robinhood.currency1].flatMap((token, index) => [
    { to: token, data: erc20.encodeFunctionData('approve', [robinhood.permit2, caps[index]]) },
    { to: robinhood.permit2, data: permit2.encodeFunctionData('approve', [token, robinhood.positionManager, caps[index] > MAX160 ? MAX160 : caps[index], deadline]) }]);
  return { approvals, mint: { to: robinhood.positionManager, data }, tickLower, tickUpper, liquidity };
}

let queue = Promise.resolve();
/** Mints the Robinhood Chain share of the capital, half as the asset at the pool's price, and sends a little ETH for fees. */
export function fundRobinhood(address, value, env = process.env) {
  const work = queue.then(async () => {
    const rpc = provider(env);
    try {
      const faucet = new Wallet(`0x${env.MAKERMIND_FAUCET_KEY.replace(/^0x/, '')}`, rpc);
      const token = (at) => new Contract(at, ['function mint(address,uint256)', 'function balanceOf(address) view returns (uint256)'], faucet);
      const held = await token(robinhood.usd).balanceOf(address);
      if (held > 0n) return { network: robinhood.network, already: true, dollars: Number(held) / UNIT };
      const price = 1.0001 ** (robinhood.currency1 === robinhood.usd ? robinhood.tick : -robinhood.tick);
      const dollars = Math.floor(value / 2);
      const assetUnits = BigInt(Math.floor(dollars / price * UNIT));
      const nonce = await faucet.getNonce('pending');
      const sent = await Promise.all([token(robinhood.usd).mint(address, BigInt(dollars) * BigInt(UNIT), { nonce }), token(robinhood.asset).mint(address, assetUnits, { nonce: nonce + 1 }),
        faucet.sendTransaction({ to: address, value: parseEther(robinhood.eth), nonce: nonce + 2 })]);
      const receipts = await Promise.all(sent.map((tx) => tx.wait(1, 120_000)));
      if (receipts.some((receipt) => receipt?.status !== 1)) reject('Robinhood Chain funding did not confirm. Try again.', 503);
      return { network: robinhood.network, value, dollars, asset: { symbol: CAPITAL_TOKEN.asset.symbol, amount: Number(assetUnits) / UNIT, price },
        transaction: `${robinhood.explorer}/tx/${sent[0].hash}` };
    } finally { rpc.destroy(); }
  });
  queue = work.catch(() => {});
  return work;
}
