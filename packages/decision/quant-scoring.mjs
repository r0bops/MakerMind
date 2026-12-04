import { scoreAgainstHolding } from './holding-score.mjs';

export { scoreAgainstHolding };

// Deterministic Quant scoring shared by the decision worker and the demo desk.
// No clock, network, random number generator or floating-point environment
// dependence beyond the documented IEEE-754 operations below. Every caller must
// pass the same units: quote units for value, token units for liquidity, a
// fractional hourly volatility (0.012 = 1.2% an hour), and a fractional fee tier.

export const FEE_TIER = 0.003;
export const NETWORK_COST = 0.4;
export const BRIDGE_COST = 1.5;
export const SIGNAL_PRICE = 0.005;
export const MIN_HALF_WIDTH = 0.001;
export const MAX_HALF_WIDTH = 0.25;
export const BOOK = { takerBps: 12, halfSpreadBps: 25, fillRate: 0.6, waitMinutes: 5 };
export const POOL_IMPACT_BPS = 5;

export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// Concentrated-liquidity inventory. `liquidity` is in the venue's liquidity
// units, prices are quote per base. The result is in token units.
export function amounts(liquidity, lower, upper, price) {
  const p = Math.sqrt(clamp(price, lower, upper));
  return { base: liquidity * (1 / p - 1 / Math.sqrt(upper)), quote: liquidity * (p - Math.sqrt(lower)) };
}

export function positionValue(position, price) {
  const { base, quote } = amounts(position.liquidity, position.lower, position.upper, price);
  return base * price + quote;
}

export function liquidityFor(value, lower, upper, price) {
  const unit = positionValue({ liquidity: 1, lower, upper }, price);
  return unit > 0 ? value / unit : 0;
}

// Expected hourly loss to arbitrage for an in-range position: L * sqrt(P) * variance / 4.
export function hourlyLvr(position, price, hourlyVol) {
  if (price <= position.lower || price >= position.upper) return 0;
  return position.liquidity * Math.sqrt(price) * hourlyVol ** 2 / 4;
}

// Fees earned per hour: the venue's volume, the fee tier, and our share of in-range liquidity.
export function hourlyFees(position, venue, price) {
  if (price <= position.lower || price >= position.upper) return 0;
  return venue.flow * FEE_TIER * position.liquidity / (position.liquidity + venue.otherLiquidity);
}

function erf(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}

// Chance the price is still inside a symmetric range after one hour.
export const stayProbability = (halfWidth, hourlyVol) => hourlyVol <= 0 ? 1 : erf(halfWidth / (hourlyVol * Math.SQRT2));

export const targetHalfWidth = (hourlyVol) => clamp(2 * hourlyVol, MIN_HALF_WIDTH, MAX_HALF_WIDTH);

export function breakEvenVol(position, venue, price) {
  const fees = hourlyFees(position, venue, price);
  return position.liquidity > 0 ? Math.sqrt(4 * fees / (position.liquidity * Math.sqrt(price))) : 0;
}

// Expected net income per hour for `value` deployed on a venue in a symmetric range.
export function expectedNet(value, halfWidth, venue, price, hourlyVol) {
  if (value <= 0) return 0;
  const position = { lower: price * (1 - halfWidth), upper: price * (1 + halfWidth) };
  position.liquidity = liquidityFor(value, position.lower, position.upper, price);
  const stay = stayProbability(halfWidth, hourlyVol);
  const exitCost = NETWORK_COST + value * 0.5 * FEE_TIER;
  return stay * (hourlyFees(position, venue, price) - hourlyLvr(position, price, hourlyVol)) - (1 - stay) * exitCost;
}

// Cost of trading `size` quote units by each route, in quote units. Lower is better.
export function routeCosts(size, hourlyVol, { urgent = false, book = BOOK } = {}) {
  const bps = (value) => size * value / 10_000;
  const pool = bps(FEE_TIER * 10_000 + POOL_IMPACT_BPS);
  const take = bps(book.takerBps + book.halfSpreadBps);
  const drift = hourlyVol * Math.sqrt(book.waitMinutes / 60) * 10_000;
  const filled = -book.halfSpreadBps + 0.8 * drift;
  const missed = FEE_TIER * 10_000 + POOL_IMPACT_BPS + 0.5 * drift;
  const rest = bps(book.fillRate * filled + (1 - book.fillRate) * missed);
  const routes = [
    { id: 'pool', label: 'Swap on the pool', cost: pool, note: 'Certain. Pool fee plus price impact.' },
    { id: 'take', label: 'Take from the order book', cost: take, note: 'Certain if there is depth. Taker fee plus spread.' },
    { id: 'rest', label: 'Rest an order on the book', cost: rest, note: `May not fill. ${Math.round(book.fillRate * 100)}% fill rate assumed.`,
      blocked: urgent ? 'Urgent trades never wait for a fill.' : book.fillRate <= 0 ? 'No fills observed on this book.' : null },
  ];
  const chosen = routes.filter((route) => !route.blocked).reduce((best, route) => route.cost < best.cost ? route : best);
  return { routes, chosen: chosen.id };
}

// One normalized scoring input shared by the dashboard, the decision worker, and
// the verification command. Returns values rounded to six decimals so a recorded
// fixture can compare them without depending on floating-point formatting.
export function scoreFixture(input) {
  const position = {
    liquidity: Number(input.position.liquidity),
    lower: Number(input.position.lower),
    upper: Number(input.position.upper),
  };
  const venue = { flow: Number(input.venue.flow), otherLiquidity: Number(input.venue.otherLiquidity) };
  const price = Number(input.price);
  const hourlyVol = Number(input.hourlyVol);
  const value = positionValue(position, price);
  const route = routeCosts(Number(input.route.size), Number(input.route.hourlyVol ?? hourlyVol), { urgent: Boolean(input.route.urgent) });
  const round = (number) => Number(number.toFixed(6));
  return {
    input: {
      price, hourlyVol, position, venue,
      route: { size: Number(input.route.size), hourlyVol: Number(input.route.hourlyVol ?? hourlyVol), urgent: Boolean(input.route.urgent) },
    },
    output: {
      positionValue: round(value),
      hourlyFees: round(hourlyFees(position, venue, price)),
      hourlyLvr: round(hourlyLvr(position, price, hourlyVol)),
      breakEvenVol: round(breakEvenVol(position, venue, price)),
      expectedNet: round(expectedNet(value, Number(input.halfWidth ?? targetHalfWidth(hourlyVol)), venue, price, hourlyVol)),
      route: { chosen: route.chosen, routes: route.routes.map(({ id, cost, blocked }) => ({ id, cost: round(cost), blocked: blocked ?? null })) },
    },
  };
}

export const SCORING_VERSION = 'quant-scoring-v1';
