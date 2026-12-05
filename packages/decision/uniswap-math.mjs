// Shared Uniswap-style position math for the read-only venue reports. BigInt only: no floating
// point enters amounts, prices or fee-growth deltas.
export const Q96 = 1n << 96n;
export const Q128 = 1n << 128n;
export const Q192 = 1n << 192n;
export const UINT256 = 1n << 256n;
export const PRICE_SCALE = 10n ** 18n;

export function wrapUint256(value) {
  const wrapped = value % UINT256;
  return wrapped < 0n ? wrapped + UINT256 : wrapped;
}

export function formatRaw(raw, decimals, { trim = true } = {}) {
  const value = BigInt(raw);
  const negative = value < 0n;
  const digits = Number(decimals);
  const text = (negative ? -value : value).toString().padStart(digits + 1, '0');
  const whole = digits === 0 ? text : text.slice(0, -digits);
  const fraction = digits === 0 ? '' : text.slice(-digits);
  const shown = trim ? fraction.replace(/0+$/, '') : fraction;
  return `${negative ? '-' : ''}${whole}${shown ? `.${shown}` : ''}`;
}

// TickMath.getSqrtRatioAtTick from Uniswap v3/v4 core, exact in BigInt.
const TICK_RATIOS = [
  0xfffcb933bd6fad37aa2d162d1a594001n, 0xfff97272373d413259a46990580e213an,
  0xfff2e50f5f656932ef12357cf3c7fdccn, 0xffe5caca7e10e4e61c3624eaa0941cd0n,
  0xffcb9843d60f6159c9db58835c926644n, 0xff973b41fa98c081472e6896dfb254c0n,
  0xff2ea16466c96a3843ec78b326b52861n, 0xfe5dee046a99a2a811c461f1969c3053n,
  0xfcbe86c7900a88aedcffc83b479aa3a4n, 0xf987a7253ac413176f2b074cf7815e54n,
  0xf3392b0822b70005940c7a398e4b70f3n, 0xe7159475a2c29b7443b29c7fa6e889d9n,
  0xd097f3bdfd2022b8845ad8f792aa5825n, 0xa9f746462d870fdf8a65dc1f90e061e5n,
  0x70d869a156d2a1b890bb3df62baf32f7n, 0x31be135f97d08fd981231505542fcfa6n,
  0x9aa508b5b7a84e1c677de54f3e99bc9n, 0x5d6af8dedb81196699c329225ee604n,
  0x2216e584f5fa1ea926041bedfe98n, 0x48a170391f7dc42444e8fa2n,
];

export function sqrtRatioAtTick(tick) {
  if (!Number.isSafeInteger(tick) || tick < -887272 || tick > 887272) throw new Error('Tick is outside the Uniswap range');
  const absolute = BigInt(tick < 0 ? -tick : tick);
  let ratio = (absolute & 1n) ? TICK_RATIOS[0] : (1n << 128n);
  for (let index = 1; index < TICK_RATIOS.length; index += 1) {
    if (absolute & (1n << BigInt(index))) ratio = (ratio * TICK_RATIOS[index]) >> 128n;
  }
  if (tick > 0) ratio = ((1n << 256n) - 1n) / ratio;
  return (ratio >> 32n) + ((ratio & 0xffffffffn) ? 1n : 0n);
}

// Amounts round up for mint semantics or down for withdrawal. At the exact bounds the position is
// all one token; the status keeps the boundary distinct from the open range.
export function positionAmountsAt(liquidity, sqrtPriceX96, tickLower, tickUpper, { roundUp = false, currentTick } = {}) {
  const size = BigInt(liquidity);
  const price = BigInt(sqrtPriceX96);
  const bottom = sqrtRatioAtTick(tickLower);
  const top = sqrtRatioAtTick(tickUpper);
  if (price === 0n || bottom === 0n || top === 0n) throw new Error('Pool price and ticks must be non-zero');
  const clamped = price < bottom ? bottom : price > top ? top : price;
  const divide = (numerator, denominator) => roundUp ? (numerator + denominator - 1n) / denominator : numerator / denominator;
  return {
    amount0: divide(size * Q96 * (top - clamped), top * clamped),
    amount1: divide(size * (clamped - bottom), Q96),
    status: price < bottom ? 'below' : price > top ? 'above' : price === bottom ? 'lower-bound' : price === top ? 'upper-bound' : 'in',
    inRange: currentTick == null ? price >= bottom && price < top : currentTick >= tickLower && currentTick < tickUpper,
    sqrtLower: bottom,
    sqrtUpper: top,
    sqrtPriceX96: price,
  };
}

// The fee-growth-inside formula from Uniswap v3/v4, including the expected uint256 wrapping.
export function feeGrowthInside({
  tick, tickLower, tickUpper,
  global0, global1,
  lowerOutside0, lowerOutside1, upperOutside0, upperOutside1,
}) {
  const current = Number(tick);
  const below0 = current >= tickLower ? BigInt(lowerOutside0) : wrapUint256(BigInt(global0) - BigInt(lowerOutside0));
  const below1 = current >= tickLower ? BigInt(lowerOutside1) : wrapUint256(BigInt(global1) - BigInt(lowerOutside1));
  const above0 = current < tickUpper ? BigInt(upperOutside0) : wrapUint256(BigInt(global0) - BigInt(upperOutside0));
  const above1 = current < tickUpper ? BigInt(upperOutside1) : wrapUint256(BigInt(global1) - BigInt(upperOutside1));
  return {
    inside0: wrapUint256(wrapUint256(BigInt(global0) - below0) - above0),
    inside1: wrapUint256(wrapUint256(BigInt(global1) - below1) - above1),
  };
}

// Value base (token1) in quote (token0) at the pool's raw price. Inputs and output are base units.
export function valueInQuoteRaw({ quoteRaw = 0n, baseRaw = 0n, sqrtPriceX96 }) {
  const price = BigInt(sqrtPriceX96);
  if (price === 0n) throw new Error('Pool price must be non-zero');
  return BigInt(quoteRaw) + (BigInt(baseRaw) * Q192) / (price * price);
}

// Human quote-per-base price, scaled by PRICE_SCALE. The decimal adjustment is exact for the
// 6/18 and 6/6 orderings used by the two funded venues.
export function quotePerBaseScaled({ sqrtPriceX96, quoteDecimals, baseDecimals }) {
  const price = BigInt(sqrtPriceX96);
  if (price === 0n) return null;
  const difference = Number(baseDecimals) - Number(quoteDecimals);
  const factor = difference >= 0 ? 10n ** BigInt(difference) : 1n;
  const divisor = difference >= 0 ? 1n : 10n ** BigInt(-difference);
  return (Q192 * factor * PRICE_SCALE) / (price * price * divisor);
}

export function basePerQuoteScaled({ sqrtPriceX96, quoteDecimals, baseDecimals }) {
  const price = BigInt(sqrtPriceX96);
  if (price === 0n) return null;
  const difference = Number(baseDecimals) - Number(quoteDecimals);
  const factor = difference >= 0 ? 10n ** BigInt(difference) : 1n;
  const divisor = difference >= 0 ? 1n : 10n ** BigInt(-difference);
  return (price * price * PRICE_SCALE * divisor) / (Q192 * factor);
}
