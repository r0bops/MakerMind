const TICK_LOG_PRICE = Math.log1p(0.0001);
const MAX_TICK = 887272;

export function planRangeChange({ position, spotTick, spacing, hourlySigma, mintOpen, anchorTick, additionalFees, totalCost }) {
  const { lower, upper } = position;
  if (![lower, upper, spotTick, spacing, anchorTick].every(Number.isSafeInteger) || spacing <= 0 || lower % spacing !== 0 ||
      upper % spacing !== 0 || lower >= upper || lower < -MAX_TICK || upper > MAX_TICK || Math.abs(spotTick) > MAX_TICK ||
      !Number.isFinite(hourlySigma) || hourlySigma < 0 || typeof mintOpen !== 'boolean' ||
      ![additionalFees, totalCost].every((value) => Number.isFinite(value) && value >= 0)) {
    throw new Error('Invalid range planning input');
  }

  const halfWidth = (upper - lower) / 2;
  const center = lower + halfWidth;
  const grid = (ticks) => Math.ceil(ticks / spacing) * spacing;
  const forecastWidth = grid(Math.max(2 * hourlySigma / TICK_LOG_PRICE, 2 * spacing));
  const drift = Math.abs(spotTick - center);
  const centerOnSpot = Math.round(spotTick / spacing) * spacing;
  const centerOnGrid = Math.round(center / spacing) * spacing;
  const proposedWidth = grid(Math.max(forecastWidth, Math.abs(spotTick - centerOnGrid) + spacing));
  const resized = proposedWidth !== halfWidth;
  const recenter = !resized && drift >= halfWidth / 2 && centerOnSpot !== center;
  if (!resized && !recenter) return { action: 'HOLD', reason: 'RANGE_STILL_SUITABLE' };

  const nextCenter = resized ? centerOnGrid : centerOnSpot;
  const width = resized ? proposedWidth : grid(halfWidth);
  const target = { lower: nextCenter - width, upper: nextCenter + width };
  if (target.lower < -MAX_TICK || target.upper > MAX_TICK || spotTick <= target.lower || spotTick >= target.upper) {
    return { action: 'HOLD', reason: 'TARGET_OUTSIDE_POOL_BOUNDS', target };
  }
  // The base asset is token0. The portion of the proposed range below spot buys it as price falls.
  const buysAboveAnchor = Math.max(target.lower, anchorTick) < Math.min(target.upper, spotTick);
  if (!mintOpen && buysAboveAnchor) return { action: 'HOLD', reason: 'BUY_LIQUIDITY_ABOVE_CLOSED_ANCHOR', target };
  if (recenter && additionalFees <= totalCost) return { action: 'HOLD', reason: 'COST_EXCEEDS_ADDITIONAL_FEES', target };

  return { action: recenter ? 'RECENTER' : width > halfWidth ? 'WIDEN' : 'NARROW', target, forecastWidth,
    expectedNetBenefit: additionalFees - totalCost };
}
