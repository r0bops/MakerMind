// Load the SDKs from their server-side CommonJS entry points.
import { createRequire } from 'node:module';

const load = createRequire(import.meta.url);
const sdk3 = () => load('@uniswap/v3-sdk');
const sdk4 = () => load('@uniswap/v4-sdk');
const token = (chainId, address, decimals) => new (load('@uniswap/sdk-core').Token)(Number(chainId), address, decimals);
const big = value => load('jsbi').BigInt(value.toString());
const native = (value) => BigInt(value.toString());

export const sdkSqrtRatioAtTick = (tick) => native(sdk3().TickMath.getSqrtRatioAtTick(tick));

// Token amounts held by a position at a price, from the SDK's SqrtPriceMath.
export function sdkPositionAmounts(liquidity, sqrtPriceX96, tickLower, tickUpper, { roundUp = false } = {}) {
  const { SqrtPriceMath, TickMath } = sdk3();
  const JSBI = load('jsbi');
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
  const { Pool, V4PositionManager, V4PositionPlanner } = sdk4();
  const { TickMath } = sdk3();
  const [currency0, currency1, fee, tickSpacing, hooks] = key;
  const token0 = token(chainId, currency0, decimals[0]);
  const token1 = token(chainId, currency1, decimals[1]);
  // The planner reads only the pool key. The price and liquidity are placeholders.
  const pool = new Pool(token0, token1, fee, tickSpacing, hooks, TickMath.getSqrtRatioAtTick(tickLower).toString(), '0', tickLower);
  const planner = new V4PositionPlanner();
  planner.addMint(pool, tickLower, tickUpper, String(liquidity), String(caps[0]), String(caps[1]), owner, '0x');
  planner.addSettlePair(token0, token1);
  return V4PositionManager.encodeModifyLiquidities(planner.finalize(), String(deadline));
}

export function sdkV3Position({ chainId, currencies, fee, sqrtPrice, currentTick, poolLiquidity, liquidity, tickLower, tickUpper }) {
  const { Pool, Position } = sdk3();
  const [token0, token1] = currencies.map(([address, decimals]) => token(chainId, address, decimals));
  const pool = new Pool(token0, token1, Number(fee), String(sqrtPrice), String(poolLiquidity), currentTick);
  const position = new Position({ pool, liquidity: String(liquidity), tickLower, tickUpper });
  return { amount0: native(position.amount0.quotient), amount1: native(position.amount1.quotient),
    inRange: currentTick >= tickLower && currentTick < tickUpper };
}

export function sdkPositionFees({ liquidity, tick, tickLower, tickUpper, feeState: f }) {
  const { TickLibrary, PositionLibrary } = sdk3();
  const outside = (a, b) => ({ feeGrowthOutside0X128: big(a), feeGrowthOutside1X128: big(b) });
  const inside = TickLibrary.getFeeGrowthInside(outside(f.lowerOutside0, f.lowerOutside1), outside(f.upperOutside0, f.upperOutside1),
    tickLower, tickUpper, tick, big(f.global0), big(f.global1));
  const [owed0, owed1] = PositionLibrary.getTokensOwed(big(f.positionLast0), big(f.positionLast1), big(liquidity), ...inside);
  return { inside0: native(inside[0]), inside1: native(inside[1]), amount0: native(owed0), amount1: native(owed1) };
}

// The caller has verified the NFT owner and pool at a pinned block.
export function sdkLiquidityCalldata({ chainId, key, decimals, action, tokenId, liquidity, limits, owner, deadline }) {
  const { V4PositionManager, V4PositionPlanner } = sdk4();
  const currencies = decimals.map((digits, i) => token(chainId, key[i], digits));
  const planner = new V4PositionPlanner();
  if (action === 'increase') {
    planner.addIncrease(String(tokenId), String(liquidity), String(limits[0]), String(limits[1]));
    // Accrued fees can make either currency payable to the owner during an increase.
    for (const currency of currencies) planner.addCloseCurrency(currency);
  } else if (action === 'decrease' || action === 'collect') {
    planner.addDecrease(String(tokenId), String(liquidity), String(limits[0]), String(limits[1]));
    planner.addTakePair(...currencies, owner);
  } else throw new Error('Unsupported liquidity action');
  return V4PositionManager.encodeModifyLiquidities(planner.finalize(), String(deadline));
}

export function sdkV3AddLiquidity(market, { caps, tickLower, tickUpper, slippageBps, deadline, owner, tokenId }) {
  const { Pool, Position, NonfungiblePositionManager } = sdk3();
  const { Percent } = load('@uniswap/sdk-core');
  const currencies = market.tokens.map((address,i) => token(market.chainId, address, market.decimals[i]));
  const pool = new Pool(...currencies, market.fee, market.sqrtPriceX96, market.liquidity, market.currentTick);
  const position = Position.fromAmounts({pool, tickLower, tickUpper, amount0: String(caps[0]), amount1: String(caps[1]), useFullPrecision: false});
  const slippageTolerance = new Percent(slippageBps,10000);
  const amounts = position.mintAmounts, floors = position.mintAmountsWithSlippage(slippageTolerance);
  const desired = [native(amounts.amount0),native(amounts.amount1)], minimum = [native(floors.amount0),native(floors.amount1)];
  if (!desired.every((n,i) => n <= caps[i] && minimum[i] > 0n && minimum[i] <= n)) throw new Error('Mint exceeds caps or loses two-sided slippage protection');
  const target = tokenId ? { tokenId } : { recipient: owner };
  const {calldata} = NonfungiblePositionManager.addCallParameters(position,{...target,deadline,slippageTolerance});
  return {calldata, desired, minimum};
}

// SaucerSwap uses a 1500 fee tier. Use tick math directly with its onchain spacing.
export function sdkV3DepositAmounts({sqrtPriceX96}, {tickLower, tickUpper, caps}) {
  const {maxLiquidityForAmounts, TickMath} = sdk3();
  const liquidity = native(maxLiquidityForAmounts(big(sqrtPriceX96), TickMath.getSqrtRatioAtTick(tickLower),
    TickMath.getSqrtRatioAtTick(tickUpper), String(caps[0]), String(caps[1]), false));
  const {amount0,amount1} = sdkPositionAmounts(liquidity,sqrtPriceX96,tickLower,tickUpper,{roundUp:true});
  if (!liquidity || amount0>caps[0] || amount1>caps[1]) throw new Error('Insufficient two-sided range inventory');
  return [amount0,amount1];
}
