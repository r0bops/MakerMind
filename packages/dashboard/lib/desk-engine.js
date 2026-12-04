// Decision loop for the demo desk. Pure functions: no network, no clock, no randomness
// except the generator passed in. The page animates the events this returns.

export const GUARDRAILS = {
  conservative: { label: 'Conservative', baseBand: [0.40, 0.60], maxVenueShare: 0.50, maxActionShare: 0.30, dataBudget: 0.10 },
  balanced: { label: 'Balanced', baseBand: [0.35, 0.65], maxVenueShare: 0.70, maxActionShare: 0.60, dataBudget: 0.25 },
  active: { label: 'Active', baseBand: [0.25, 0.75], maxVenueShare: 1.00, maxActionShare: 1.00, dataBudget: 0.50 },
};

export const ACTION_LABELS = {
  resize: 'Resize a range',
  recentre: 'Recentre a range',
  shift: 'Move liquidity between venues',
  reduce: 'Withdraw liquidity',
  redeploy: 'Redeploy idle funds',
  hedge: 'Hedge trade',
};

export const APPROVAL_MODES = {
  auto: 'Auto-approve inside the guardrail',
  selected: 'Ask me for selected actions',
  manual: 'Ask me every time',
};

const FEE_TIER = 0.003;
const NETWORK_COST = 0.4;      // quote units per transaction (testnet-sized)
const BRIDGE_COST = 1.5;
const SIGNAL_PRICE = 0.005;    // HBAR per paid reading
const MIN_HALF_WIDTH = 0.001;
const MAX_HALF_WIDTH = 0.25;
const BOOK = { takerBps: 12, halfSpreadBps: 25, fillRate: 0.6, waitMinutes: 5 };
const POOL_IMPACT_BPS = 5;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// --- Concentrated liquidity ---------------------------------------------------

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

// --- Order book or pool -------------------------------------------------------

// Cost of trading `size` quote units by each route, in quote units. Lower is better.
export function routeCosts(size, hourlyVol, { urgent = false, book = BOOK } = {}) {
  const bps = (value) => size * value / 10_000;
  const pool = bps(FEE_TIER * 10_000 + POOL_IMPACT_BPS);
  const take = bps(book.takerBps + book.halfSpreadBps);
  const drift = hourlyVol * Math.sqrt(book.waitMinutes / 60) * 10_000; // bps the price can move while waiting
  const filled = -book.halfSpreadBps + 0.8 * drift;                     // earn the spread, pay for being picked off
  const missed = FEE_TIER * 10_000 + POOL_IMPACT_BPS + 0.5 * drift;     // fall back to the pool, later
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

// --- Desk state ---------------------------------------------------------------

export const VENUES = [
  { id: 'saucerswap', name: 'SaucerSwap', chain: 'Hedera', logo: '/logos/saucerswap.png', share: 0.45, flowShare: 0.45,
    evidence: { label: 'Testnet vault', url: 'https://hashscan.io/testnet/contract/0.0.11722277' } },
  { id: 'robinhood', name: 'Robinhood', chain: 'Robinhood Chain', logo: '/logos/robinhood.svg', share: 0.35, flowShare: 0.35,
    evidence: { label: 'Testnet position 1102981', url: 'https://explorer.testnet.chain.robinhood.com/tx/0x82c8d884124b60eefb403c007e4ec85b84afffec3c1dac1cd60366af1b099bf6' } },
  { id: 'uniswap', name: 'Uniswap', chain: 'Sepolia', logo: '/logos/uniswap.svg', share: 0.20, flowShare: 0.20 },
];

export function createDesk({ price, capital = 10_000, halfWidth = 0.03, totalFlow = capital * 15, shares = null }) {
  // `shares` picks the venues: { saucerswap: 0.5, robinhood: 0.5 } leaves Uniswap unused.
  const chosen = shares ? VENUES.map((venue) => ({ ...venue, share: shares[venue.id] ?? 0, flowShare: shares[venue.id] ?? 0 })) : VENUES;
  const reference = liquidityFor(capital * 0.2, price * (1 - halfWidth), price * (1 + halfWidth), price);
  const venues = chosen.map((venue) => {
    const lower = price * (1 - halfWidth), upper = price * (1 + halfWidth);
    const liquidity = liquidityFor(capital * venue.share, lower, upper, price);
    return { ...venue, flow: totalFlow * venue.flowShare, otherLiquidity: Math.max(liquidity, reference) * 49, position: { liquidity, lower, upper } };
  });
  const start = venues.reduce((sum, { position }) => {
    const held = amounts(position.liquidity, position.lower, position.upper, price);
    return { base: sum.base + held.base, quote: sum.quote + held.quote };
  }, { base: 0, quote: 0 });
  return { price, capital, totalFlow, venues, idle: { base: 0, quote: 0 }, start, fees: 0, costs: 0, spent: 0, pass: 0, pending: null, vetoed: [] };
}

export function summary(desk, price = desk.price) {
  let base = desk.idle.base, quote = desk.idle.quote, deployed = 0;
  for (const { position } of desk.venues) {
    const held = amounts(position.liquidity, position.lower, position.upper, price);
    base += held.base; quote += held.quote; deployed += held.base * price + held.quote;
  }
  const value = base * price + quote + desk.fees - desk.costs;
  return { value, deployed, idle: desk.idle.base * price + desk.idle.quote, baseShare: base * price / (base * price + quote),
    hold: desk.start.base * price + desk.start.quote };
}

export const halfWidthOf = ({ lower, upper }) => (upper - lower) / (upper + lower);

// Value of the whole desk and of simply holding, across a price grid. Drives the payoff chart.
export function payoffCurve(desk, span = 0.15, points = 61) {
  return Array.from({ length: points }, (_, index) => {
    const price = desk.price * (1 - span + 2 * span * index / (points - 1));
    const totals = summary(desk, price);
    return { price, desk: totals.value, hold: totals.hold + desk.fees - desk.costs };
  });
}

export function economics(desk, hourlyVol) {
  let fees = 0, lvr = 0, weight = 0, breakEven = 0;
  for (const venue of desk.venues) {
    const value = positionValue(venue.position, desk.price);
    fees += hourlyFees(venue.position, venue, desk.price);
    lvr += hourlyLvr(venue.position, desk.price, hourlyVol);
    breakEven += breakEvenVol(venue.position, venue, desk.price) * value; weight += value;
  }
  if (!weight) {
    // Nothing deployed: quote the break-even of a fresh position so the dial still has a marker.
    const venue = desk.venues[0], width = targetHalfWidth(hourlyVol);
    const position = { lower: desk.price * (1 - width), upper: desk.price * (1 + width) };
    position.liquidity = liquidityFor(desk.capital * venue.share, position.lower, position.upper, desk.price);
    return { fees: 0, lvr: 0, breakEven: breakEvenVol(position, venue, desk.price) };
  }
  return { fees, lvr, breakEven: breakEven / weight };
}

// --- One pass of the loop -----------------------------------------------------

function candidates(desk, hourlyVol, guardrail) {
  const { price } = desk;
  const totals = summary(desk);
  const list = [{ type: 'keep', label: 'Keep everything as it is', score: 0 }];
  const target = targetHalfWidth(hourlyVol);
  const deployedValue = (venue) => positionValue(venue.position, price);

  for (const venue of desk.venues) {
    const value = deployedValue(venue);
    if (value < 1) continue;
    const width = halfWidthOf(venue.position);
    const centre = (venue.position.lower + venue.position.upper) / 2;
    const now = expectedNet(value, width, venue, price, hourlyVol);
    const offCentre = Math.abs(price - centre) / (centre * width);
    if (Math.abs(target - width) / width > 0.25) {
      list.push({ type: 'resize', venue: venue.id, halfWidth: target, from: width,
        label: `${target > width ? 'Widen' : 'Narrow'} ${venue.name} from ±${pct(width)} to ±${pct(target)}`,
        score: expectedNet(value, target, venue, price, hourlyVol) - now - NETWORK_COST });
    } else if (offCentre > 0.5) {
      list.push({ type: 'recentre', venue: venue.id, halfWidth: width,
        label: `Recentre ${venue.name} on ${price.toFixed(2)}`,
        score: expectedNet(value, width, venue, price, hourlyVol) * offCentre - NETWORK_COST - value * 0.25 * FEE_TIER });
    }
  }

  // Pull liquidity when no range pays for the risk at this volatility.
  const bestNet = desk.venues.reduce((sum, venue) => sum + expectedNet(deployedValue(venue), target, venue, price, hourlyVol), 0);
  if (totals.deployed > 1 && bestNet < 0) {
    for (const share of [0.3, 0.6, 1]) {
      list.push({ type: 'reduce', share, label: `Withdraw ${Math.round(share * 100)}% of liquidity on every venue`,
        score: -bestNet * share - NETWORK_COST * desk.venues.length });
    }
  }
  const balanced = Math.abs(totals.baseShare - 0.5) <= 0.03;
  if (totals.idle > 0.05 * totals.value && bestNet >= 0 && balanced) {
    const gain = desk.venues.reduce((sum, venue) => sum + expectedNet(totals.idle * venue.flowShare, target, venue, price, hourlyVol), 0);
    list.push({ type: 'redeploy', halfWidth: target, label: `Redeploy idle funds at ±${pct(target)}`, score: gain - NETWORK_COST * desk.venues.length });
  }

  // Follow the order flow, inside the per-venue cap.
  if (totals.deployed > 1) {
    const from = [...desk.venues].sort((a, b) => (b.share - b.flowShare) - (a.share - a.flowShare))[0];
    const to = [...desk.venues].sort((a, b) => (b.flowShare - b.share) - (a.flowShare - a.share))[0];
    const move = Math.min(from.share - from.flowShare, to.flowShare - to.share, guardrail.maxVenueShare - to.share);
    if (from.id !== to.id && move > 0.08) {
      const value = totals.deployed * move;
      const gain = expectedNet(value, halfWidthOf(to.position), to, price, hourlyVol) - expectedNet(value, halfWidthOf(from.position), from, price, hourlyVol);
      list.push({ type: 'shift', from: from.id, to: to.id, share: move,
        label: `Move ${Math.round(move * 100)}% of liquidity from ${from.name} to ${to.name}`,
        score: gain * 6 - BRIDGE_COST - 2 * NETWORK_COST }); // judged over a six-hour horizon
    }
  }

  // Hedge: bring the share held in the stock token back inside the band, or to its floor when volatility is extreme.
  const [low, high] = guardrail.baseBand;
  const fresh = economics(desk, hourlyVol);
  const stressed = fresh.breakEven > 0 && hourlyVol > 2 * fresh.breakEven;
  const unwind = !stressed && bestNet >= 0 && totals.idle > 0.05 * totals.value && !balanced;
  const wanted = totals.baseShare > high + 0.005 ? high : totals.baseShare < low - 0.005 ? low
    : stressed && totals.baseShare > low + 0.02 ? low : unwind ? 0.5 : null;
  if (wanted != null) {
    const size = Math.abs(totals.baseShare - wanted) * totals.value;
    const sell = wanted < totals.baseShare;
    const available = sell ? desk.idle.base * price : desk.idle.quote;
    const trade = Math.min(size, available);
    if (trade > 25) {
      const urgent = stressed;
      const route = routeCosts(trade, hourlyVol, { urgent });
      const cost = route.routes.find(({ id }) => id === route.chosen).cost;
      list.push({ type: 'hedge', sell, size: trade, targetShare: wanted, route, urgent,
        label: `${sell ? 'Sell' : 'Buy'} ${trade.toFixed(0)} of the stock token to hold ${Math.round(wanted * 100)}%`,
        score: (unwind ? Math.max(bestNet, 1) : trade * hourlyVol * (urgent ? 1 : 0.5)) - cost - NETWORK_COST });
    }
  }
  return list.sort((a, b) => b.score - a.score);
}

const pct = (value) => `${(value * 100).toFixed(value < 0.01 ? 2 : 1)}%`;

function review(action, desk, guardrail) {
  if (action.type === 'keep') return { status: 'APPROVE', reason: 'No change proposed.' };
  if (action.type === 'reduce' && action.share > guardrail.maxActionShare) {
    return { status: 'VETO', reason: `The ${guardrail.label} guardrail allows at most ${Math.round(guardrail.maxActionShare * 100)}% in one action.` };
  }
  if (action.type === 'shift') {
    const to = desk.venues.find(({ id }) => id === action.to);
    if (desk.outOfSync?.[to.id]) return { status: 'VETO', reason: `${to.name}'s price is out of line with the other venues (${desk.outOfSync[to.id]}). No new liquidity goes there.` };
    if (to.share + action.share > guardrail.maxVenueShare + 1e-9) {
      return { status: 'VETO', reason: `That would put more than ${Math.round(guardrail.maxVenueShare * 100)}% on one venue.` };
    }
  }
  if (action.type === 'hedge' && action.route.chosen === 'rest' && action.urgent) {
    return { status: 'VETO', reason: 'An urgent hedge cannot wait for a fill.' };
  }
  return { status: 'APPROVE', reason: {
    resize: 'The new range is funded only by the old one.', recentre: 'The new range is funded only by the old one.',
    reduce: 'Proceeds stay in the vault. No trade is made.', redeploy: 'Deployment stays inside the venue caps.',
    shift: 'Both venues stay inside their caps and the total is unchanged.',
    hedge: 'The trade moves the mix back inside the band.' }[action.type] };
}

export const needsOwner = (action, approval) => action.type !== 'keep'
  && (approval.mode === 'manual' || (approval.mode === 'selected' && approval.ask.includes(action.type)));

/**
 * One pass: Analyst reads and buys data, Quant scores, Risk Officer reviews, then either the
 * Executor acts or the action waits for the owner. Returns the next desk and the events to show.
 */
export function runPass(desk, { price, liveVol, dialVol = null, guardrail, approval, flowShares, elapsedHours = 0, at, outOfSync = {} }) {
  const next = structuredClone(desk);
  next.outOfSync = outOfSync;   // venues whose own price disagrees with the others: no new liquidity goes there
  next.pass += 1; next.price = price;
  if (flowShares) next.venues.forEach((venue, index) => { venue.flowShare = flowShares[index]; venue.flow = next.totalFlow * flowShares[index]; });
  const id = `pass-${next.pass}`;
  const events = [];
  const emit = (actor, type, payload) => events.push({ id: `${id}:${events.length}`, decisionId: id, at, actor, type, payload });

  // Income and loss accrued since the last pass, at the volatility the market actually had.
  for (const venue of next.venues) next.fees += hourlyFees(venue.position, venue, price) * elapsedHours;

  const injected = dialVol != null;
  let hourlyVol = injected ? dialVol : liveVol;
  emit('Analyst', 'agent.started', { task: 'Reading prices on three venues' });
  if (injected) {
    emit('Analyst', 'signal', { name: 'Hourly volatility', value: pct(hourlyVol), source: 'injected', note: 'Test reading from the dial' });
  } else if (next.spent + SIGNAL_PRICE <= guardrail.dataBudget + 1e-9) {
    next.spent += SIGNAL_PRICE;
    emit('Analyst', 'payment.settled', { amount: SIGNAL_PRICE, asset: 'HBAR', resource: 'Volatility forecast, next hour', protocol: 'x402' });
    emit('Analyst', 'signal', { name: 'Hourly volatility', value: pct(hourlyVol), source: 'paid' });
  } else {
    emit('Analyst', 'signal', { name: 'Hourly volatility', value: pct(hourlyVol), source: 'free', note: 'Data budget used up. Using the free estimate.' });
  }

  const scored = candidates(next, hourlyVol, guardrail);
  let verdict, action;
  // Take the best action the Risk Officer accepts; show any veto on the way.
  for (const option of scored) {
    if (option.score <= 0 && option.type !== 'keep') continue;
    const result = review(option, next, guardrail);
    if (!next.vetoed.includes(option.label)) emit('Analyst', 'proposal', { action: option.type, task: option.label });
    if (result.status === 'VETO') {
      if (!next.vetoed.includes(option.label)) emit('Risk Officer', 'risk.verdict', { status: 'VETO', action: option.label, reason: result.reason });
      next.vetoed = [...next.vetoed, option.label].slice(-12);
      continue;
    }
    action = option; verdict = result; break;
  }
  emit('Analyst', 'agent.completed', { task: 'Proposal sent' });
  emit('Quant', 'score', { unit: 'per hour against keeping', options: scored.slice(0, 5).map(({ type, label, score }) => ({ type, label, score, chosen: action && label === action.label })) });
  if (action.type === 'hedge') emit('Quant', 'route', { ...action.route, size: action.size });
  emit('Risk Officer', 'risk.verdict', { status: verdict.status, action: action.label, reason: verdict.reason });

  if (action.type === 'keep') return { desk: next, events, hourlyVol };
  if (needsOwner(action, approval)) {
    next.pending = { ...action, id, hourlyVol, injected };
    emit('Owner', 'approval.requested', { action: action.label, mode: APPROVAL_MODES[approval.mode] });
    return { desk: next, events, hourlyVol };
  }
  emit('Owner', 'approval.auto', { action: action.label, note: 'Inside the guardrail. No signature needed.' });
  return { desk: execute(next, action, { id, at, events, injected }), events, hourlyVol };
}

/** Apply an approved action. Appends Executor events to `events`. */
export function execute(desk, action, { id, at, events, injected = false }) {
  const next = structuredClone(desk);
  const { price } = next;
  next.pending = null;
  const emit = (type, payload) => events.push({ id: `${id}:x${events.length}`, decisionId: id, at, actor: 'Executor', type, payload: { ...payload, injected } });
  const rebuild = (venue, value, halfWidth) => {
    venue.position.lower = price * (1 - halfWidth); venue.position.upper = price * (1 + halfWidth);
    venue.position.liquidity = liquidityFor(value, venue.position.lower, venue.position.upper, price);
  };
  const charge = (cost) => { next.costs += cost; };
  const reshare = () => {
    const total = next.venues.reduce((sum, venue) => sum + positionValue(venue.position, price), 0);
    if (total > 0) next.venues.forEach((venue) => { venue.share = positionValue(venue.position, price) / total; });
  };
  emit('agent.started', { task: action.label });

  if (action.type === 'resize' || action.type === 'recentre') {
    const venue = next.venues.find(({ id: venueId }) => venueId === action.venue);
    const value = positionValue(venue.position, price);
    rebuild(venue, value, action.halfWidth); charge(NETWORK_COST);
    emit('position.changed', { venue: venue.name, venues: [venue.id], change: action.type, range: [venue.position.lower, venue.position.upper] });
  } else if (action.type === 'reduce') {
    for (const venue of next.venues) {
      const held = amounts(venue.position.liquidity * action.share, venue.position.lower, venue.position.upper, price);
      next.idle.base += held.base; next.idle.quote += held.quote;
      venue.position.liquidity *= 1 - action.share; charge(NETWORK_COST);
    }
    emit('position.changed', { venue: 'All venues', venues: next.venues.map((venue) => venue.id), direction: 'toVault', change: 'reduce', removed: `${Math.round(action.share * 100)}%`, to: 'vault' });
  } else if (action.type === 'redeploy') {
    const value = next.idle.base * price + next.idle.quote;
    next.idle = { base: 0, quote: 0 };
    const open = next.venues.filter((venue) => !next.outOfSync?.[venue.id] && venue.flowShare > 0);
    const weight = open.reduce((sum, venue) => sum + venue.flowShare, 0) || 1;
    for (const venue of next.venues) { rebuild(venue, positionValue(venue.position, price) + (open.includes(venue) ? value * venue.flowShare / weight : 0), action.halfWidth); charge(NETWORK_COST); }
    reshare();
    emit('position.changed', { venue: 'All venues', venues: next.venues.map((venue) => venue.id), direction: 'fromVault', change: 'redeploy', from: 'vault' });
  } else if (action.type === 'shift') {
    const from = next.venues.find(({ id: v }) => v === action.from), to = next.venues.find(({ id: v }) => v === action.to);
    const total = next.venues.reduce((sum, venue) => sum + positionValue(venue.position, price), 0);
    const value = total * action.share;
    emit('venue.transfer', { amount: value.toFixed(0), asset: 'mUSD value', venue: `${from.name} → ${to.name}`, venues: [from.id, to.id], status: 'IN_TRANSIT', via: 'LayerZero' });
    rebuild(from, positionValue(from.position, price) - value, halfWidthOf(from.position));
    rebuild(to, positionValue(to.position, price) + value, halfWidthOf(to.position));
    charge(BRIDGE_COST + 2 * NETWORK_COST); reshare();
    emit('venue.transfer', { amount: value.toFixed(0), asset: 'mUSD value', venue: `${from.name} → ${to.name}`, venues: [from.id, to.id], status: 'DELIVERED', via: 'LayerZero' });
  } else if (action.type === 'hedge') {
    const before = summary(next).baseShare;
    const route = action.route.routes.find(({ id: r }) => r === action.route.chosen);
    if (action.sell) { next.idle.base -= action.size / price; next.idle.quote += action.size; }
    else { next.idle.base += action.size / price; next.idle.quote -= action.size; }
    charge(Math.max(route.cost, 0) + NETWORK_COST);
    emit('hedge.updated', { beforePct: (before * 100).toFixed(1), afterPct: (summary(next).baseShare * 100).toFixed(1), unit: 'percent', route: route.label, venues: ['vault'] });
  }
  emit('execution.receipt', { status: 'SETTLED', action: action.label });
  emit('agent.completed', { task: 'Settled' });
  return next;
}
