// The official Uniswap SDKs. The v4 SDK builds the mint calldata on the
// execution path (see prepareUniswapMint), and the v3 SDK is the reference for
// our position maths. The SDKs are loaded on first use, so importing this
// module is free for code that only reads positions or quotes.
//   @uniswap/v3-sdk: TickMath and SqrtPriceMath (the same maths v4 uses)
//   @uniswap/v4-sdk: Pool, V4PositionPlanner and V4PositionManager
// The SDKs ship CommonJS that Node's ES module loader cannot import directly.
import { createRequire } from 'node:module';

const load = createRequire(import.meta.url);
let loaded;
function sdk() {
  loaded ??= { JSBI: load('jsbi'), Token: load('@uniswap/sdk-core').Token, ...pick(load('@uniswap/v3-sdk'), ['SqrtPriceMath', 'TickMath']),
    ...pick(load('@uniswap/v4-sdk'), ['Pool', 'V4PositionManager', 'V4PositionPlanner']) };
  return loaded;
}
const pick = (source, names) => Object.fromEntries(names.map((name) => [name, source[name]]));
const big = (value) => sdk().JSBI.BigInt(value.toString());
const native = (value) => BigInt(value.toString());

export const sdkSqrtRatioAtTick = (tick) => native(sdk().TickMath.getSqrtRatioAtTick(tick));

// Token amounts held by a position at a price, from the SDK's SqrtPriceMath.
export function sdkPositionAmounts(liquidity, sqrtPriceX96, tickLower, tickUpper, { roundUp = false } = {}) {
  const { JSBI, SqrtPriceMath, TickMath } = sdk();
  const bottom = TickMath.getSqrtRatioAtTick(tickLower);
  const top = TickMath.getSqrtRatioAtTick(tickUpper);
  const price = big(sqrtPriceX96);
  const clamped = JSBI.lessThan(price, bottom) ? bottom : JSBI.greaterThan(price, top) ? top : price;
  return {
    amount0: native(SqrtPriceMath.getAmount0Delta(clamped, top, big(liquidity), roundUp)),
    amount1: native(SqrtPriceMath.getAmount1Delta(bottom, clamped, big(liquidity), roundUp)),
  };
}

// The v4 mint-and-settle call, built with the SDK's planner. `key` is the pool
// key [currency0, currency1, fee, tickSpacing, hooks]; decimals are [d0, d1].
export function sdkMintCalldata({ chainId, key, decimals, owner, tickLower, tickUpper, liquidity, caps, deadline }) {
  const { Pool, TickMath, Token, V4PositionManager, V4PositionPlanner } = sdk();
  const [currency0, currency1, fee, tickSpacing, hooks] = key;
  const token0 = new Token(Number(chainId), currency0, decimals[0]);
  const token1 = new Token(Number(chainId), currency1, decimals[1]);
  // The planner reads only the pool key. The price and liquidity are placeholders.
  const pool = new Pool(token0, token1, fee, tickSpacing, hooks, TickMath.getSqrtRatioAtTick(tickLower).toString(), '0', tickLower);
  const planner = new V4PositionPlanner();
  planner.addMint(pool, tickLower, tickUpper, String(liquidity), String(caps[0]), String(caps[1]), owner, '0x');
  planner.addSettlePair(token0, token1);
  return V4PositionManager.encodeModifyLiquidities(planner.finalize(), String(deadline));
}
