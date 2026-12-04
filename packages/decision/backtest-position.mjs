import { positionUnitAmounts } from './pool-price.mjs';
import { scoreAgainstHolding } from './holding-score.mjs';

const BPS = 10_000;
const EPSILON = 1e-8;

export function lpAmounts(position, price) {
  if (!position) return { base: 0, quote: 0 };
  const unit = positionUnitAmounts(price, position.lower, position.upper);
  return { base: unit.base * position.liquidity, quote: unit.quote * position.liquidity };
}

export function inventory(account, price) {
  const lp = lpAmounts(account.position, price);
  return { base: lp.base + account.idle.base, quote: lp.quote + account.idle.quote };
}

export function openingAccounts({ lower, upper, capital }, price) {
  const unit = positionUnitAmounts(price, lower, upper);
  const liquidity = capital / (unit.base * price + unit.quote);
  const position = { lower, upper, liquidity, referenceLiquidity: liquidity };
  const starting = lpAmounts(position, price);
  const account = () => ({ position, idle: { base: 0, quote: 0 }, fees: 0, networkCost: 0, swapCost: 0 });
  return { hold: { ...account(), position: null, idle: starting }, static: account(), rule: account(), makerMind: account() };
}

export function accrueFees(account, bar, feeRate, feeShare) {
  if (account.position && bar.low >= account.position.lower && bar.high < account.position.upper) {
    const quoteVolume = bar.volume * (bar.volumeInBase ? bar.close : 1);
    const fee = quoteVolume * feeRate * feeShare * Math.min(1, account.position.liquidity / account.position.referenceLiquidity);
    account.idle.quote += fee;
    account.fees += fee;
  }
}

function replacePosition(account, terms, price, rate, canBuy) {
  const all = inventory(account, price);
  const unit = positionUnitAmounts(price, terms.lower, terms.upper);
  const total = all.base * price + all.quote;
  const net = 1 - rate;
  const unitValue = unit.base * price + unit.quote;
  // Bound the requested liquidity by the available tokens after either swap direction.
  const feasible = Math.min((all.base * price / net + all.quote) / (unit.base * price / net + unit.quote),
    (all.base + all.quote / (price * net)) / (unit.base + unit.quote / (price * net)),
    canBuy || unit.base === 0 ? Infinity : all.base / unit.base);
  const liquidity = Math.min(total * terms.deployBps / BPS / unitValue, feasible);
  if (liquidity <= EPSILON) return null;
  const base = unit.base * liquidity;
  const quote = unit.quote * liquidity;
  const buyQuote = Math.max(0, base - all.base) * price / net;
  const sellBase = Math.max(0, quote - all.quote) / (price * net);
  const idle = { base: Math.max(0, all.base + buyQuote * net / price - sellBase - base),
    quote: Math.max(0, all.quote - buyQuote + sellBase * price * net - quote) };
  return { position: { lower: terms.lower, upper: terms.upper, liquidity,
    referenceLiquidity: liquidity * BPS / terms.deployBps }, idle, swapCost: (buyQuote + sellBase * price) * rate,
    tradedQuote: buyQuote + sellBase * price, direction: buyQuote > EPSILON ? 'BUY_BASE' : sellBase > EPSILON ? 'SELL_BASE' : null };
}

function reducePosition(account, bps, price) {
  if (!account.position) return null;
  const remaining = account.position.liquidity * (BPS - bps) / BPS;
  const released = lpAmounts({ ...account.position, liquidity: account.position.liquidity - remaining }, price);
  return { position: remaining > EPSILON ? { ...account.position, liquidity: remaining } : null,
    idle: { base: account.idle.base + released.base, quote: account.idle.quote + released.quote },
    swapCost: 0, tradedQuote: 0, direction: null };
}

function hedge(account, terms, price, rate, canBuy) {
  const all = inventory(account, price);
  const target = terms.targetBaseBps / BPS;
  const excess = all.base * price - target * (all.base * price + all.quote);
  const buy = excess < 0;
  if (buy && !canBuy) return null;
  const tradedQuote = buy ? Math.min(account.idle.quote, -excess / (1 - rate + target * rate))
    : Math.min(account.idle.base * price, excess / (1 - target * rate));
  if (tradedQuote <= EPSILON) return null;
  const net = tradedQuote * (1 - rate);
  const idle = buy ? { base: account.idle.base + net / price, quote: account.idle.quote - tradedQuote }
    : { base: Math.max(0, account.idle.base - tradedQuote / price), quote: account.idle.quote + net };
  return { position: account.position, idle, swapCost: tradedQuote * rate, tradedQuote, direction: buy ? 'BUY_BASE' : 'SELL_BASE' };
}

export function simulateAction(account, terms, price, settings, canBuy = true) {
  if (!['REDUCE', 'RECENTER', 'HEDGE'].includes(terms.type)) throw new Error('Unknown backtest action');
  const rate = settings.swapCostBps / BPS;
  const result = terms.type === 'REDUCE' ? reducePosition(account, terms.reduceBps, price) :
    terms.type === 'RECENTER' ? replacePosition(account, terms, price, rate, canBuy) : hedge(account, terms, price, rate, canBuy);
  if (!result) return null;
  const { tradedQuote, direction, ...state } = result;
  const next = { ...account, ...state, networkCost: account.networkCost + settings.networkCost,
    swapCost: account.swapCost + result.swapCost };
  return { next, tradedQuote, direction, networkCost: settings.networkCost, swapCost: result.swapCost };
}

export function accountValue(account, poolPrice, mark, holdValue) {
  const { base, quote } = inventory(account, poolPrice);
  return scoreAgainstHolding(base * mark + quote, holdValue, account.networkCost);
}
