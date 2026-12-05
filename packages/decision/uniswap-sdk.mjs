// The official Uniswap SDKs, used as the reference for our own position maths
// and for the v4 mint we sent on Robinhood Chain testnet. This module is only
// imported by the check command and the tests, so the dashboard bundle and the
// execution path do not depend on it.
//   @uniswap/v3-sdk: TickMath and SqrtPriceMath (the same maths v4 uses)
//   @uniswap/v4-sdk: Pool, V4PositionPlanner and V4PositionManager
// The SDKs ship CommonJS that Node's ES module loader cannot import directly.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const JSBI = require('jsbi');
const { Token } = require('@uniswap/sdk-core');
const { SqrtPriceMath, TickMath } = require('@uniswap/v3-sdk');
const { Pool, V4PositionManager, V4PositionPlanner } = require('@uniswap/v4-sdk');

const big = (value) => JSBI.BigInt(value.toString());
const native = (value) => BigInt(value.toString());

export const sdkSqrtRatioAtTick = (tick) => native(TickMath.getSqrtRatioAtTick(tick));

// Token amounts held by a position at a price, from the SDK's SqrtPriceMath.
export function sdkPositionAmounts(liquidity, sqrtPriceX96, tickLower, tickUpper, { roundUp = false } = {}) {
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
