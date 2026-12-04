const Q192 = 1n << 192n;
const Q96 = 1n << 96n;
const PRICE_SCALE = 100_000_000n;

function sqrt(n) {
  if (n < 2n) return n;
  let root = 1n << BigInt(Math.ceil(n.toString(2).length / 2));
  for (let next = (root + n / root) / 2n; next < root; next = (root + n / root) / 2n) root = next;
  return root;
}

export function parsePrice(decimal) {
  if (typeof decimal !== 'string' || !/^\d+(?:\.\d{1,8})?$/.test(decimal)) throw new Error('Price must have at most eight decimal places');
  const [whole, fraction = ''] = decimal.split('.');
  const price = BigInt(whole) * PRICE_SCALE + BigInt(fraction.padEnd(8, '0'));
  if (price <= 0n) throw new Error('Price must be positive');
  return price;
}

// The replay pair holds two tokens with the same number of decimals.
export function sqrtPriceFor(price, baseIsToken0) {
  return sqrt(baseIsToken0 ? Q192 * price / PRICE_SCALE : Q192 * PRICE_SCALE / price);
}

export function priceForSqrt(sqrtPrice, baseIsToken0) {
  const squared = sqrtPrice * sqrtPrice;
  return baseIsToken0 ? squared * PRICE_SCALE / Q192 : Q192 * PRICE_SCALE / squared;
}

export function formatPrice(price) {
  return `${price / PRICE_SCALE}.${(price % PRICE_SCALE).toString().padStart(8, '0')}`;
}

export function priceWithinBps(observed, target, tolerance) {
  const distance = observed > target ? observed - target : target - observed;
  return distance * 10_000n <= target * tolerance;
}

// Concentrated liquidity settles in token base units, with withdrawals rounded down.
export function positionAmounts(liquidity, price, lower, upper) {
  const clamped = price < lower ? lower : price > upper ? upper : price;
  return [liquidity * Q96 * (upper - clamped) / (upper * clamped), liquidity * (clamped - lower) / Q96];
}

// Continuous token amounts per liquidity unit for historical simulations.
export function positionUnitAmounts(price, lower, upper) {
  const bottom = Math.sqrt(lower);
  const top = Math.sqrt(upper);
  const root = Math.min(top, Math.max(bottom, Math.sqrt(price)));
  return { base: (top - root) / (root * top), quote: root - bottom };
}
