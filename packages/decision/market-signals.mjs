import { HOUR, MINUTE, DAY } from './recorded-market.mjs';
import { positionUnitAmounts } from './pool-price.mjs';

const WINDOW = 60;
const DECAY = 0.94;
const MAX_PRICE_AGE = 5 * MINUTE;

export function estimateVolatility(series, asOf) {
  const end = Math.floor(asOf / MINUTE) * MINUTE;
  const start = end - WINDOW * MINUTE;
  let index = series.findLastIndex(({ at }) => at <= start);
  if (index < 0 || start - series[index].at > MAX_PRICE_AGE) return null;
  let price = series[index].close;
  let variance;
  let carriedMinutes = 0;
  for (let time = start + MINUTE; time <= end; time += MINUTE) {
    while (index + 1 < series.length && series[index + 1].at <= time) index++;
    if (time - series[index].at > MAX_PRICE_AGE) return null;
    if (series[index].at !== time) carriedMinutes++;
    const next = series[index].close;
    const squaredReturn = Math.log(next / price) ** 2;
    variance = variance === undefined ? squaredReturn : DECAY * variance + (1 - DECAY) * squaredReturn;
    price = next;
  }
  return { price, observedAt: series[index].at, lookbackMinutes: WINDOW, carriedMinutes, decay: DECAY,
    hourlyVariance: WINDOW * variance, hourlySigma: Math.sqrt(WINDOW * variance) };
}

function volumeSince(series, asOf) {
  return series.reduce((sum, candle) => candle.at > asOf - HOUR && candle.at <= asOf ? sum + candle.volume : sum, 0);
}

function marketMood(mood, asOf) {
  const point = mood?.findLast(({ at }) => at <= asOf);
  if (!point || asOf - point.at >= DAY) return { status: 'unavailable', deploymentCapBps: 4000 };
  const state = point.value <= 35 ? 'stressed' : point.value <= 45 ? 'nervous' : 'calm';
  return { status: 'recorded', state, value: point.value, usableAt: point.at,
    deploymentCapBps: { calm: 8500, nervous: 6500, stressed: 4000 }[state] };
}

function leadingImbalance(market, asOf) {
  if (market.liquidity) {
    const index = market.liquidity.findLastIndex(({ at }) => at <= asOf);
    const current = market.liquidity[index];
    const previous = market.liquidity[index - 1];
    if (!current || !previous || asOf - current.at > 1.5 * HOUR || current.at - previous.at > 1.5 * HOUR) return null;
    const changePercentagePoints = current.usdtSharePct - previous.usdtSharePct;
    return { source: 'Curve 3pool', observedAt: current.at, usdtSharePct: current.usdtSharePct, changePercentagePoints,
      warning: changePercentagePoints <= -4 || current.usdtSharePct < 25 };
  }
  const v3Volume = volumeSince(market.v3, asOf);
  const v4Volume = volumeSince(market.v4, asOf);
  const total = v3Volume + v4Volume;
  return total > 0 ? { source: 'HIMS/USDG Uniswap v3 and v4', windowEnd: asOf, v3Volume, v4Volume, v4Share: v4Volume / total } : null;
}

function feeAndLoss(market, volatility, asOf) {
  if (!volatility) return null;
  const { lower, upper, capital, feeShare } = market.position;
  const { price, hourlyVariance } = volatility;
  const amounts = positionUnitAmounts(price, lower, upper);
  const valuePerLiquidity = amounts.base * price + amounts.quote;
  const liquidity = capital / valuePerLiquidity;
  const active = price > lower && price < upper;
  // Within the range, the position's base reserve derivative is -L / (2 * price^1.5).
  const lvrPerHour = active ? liquidity * Math.sqrt(price) * hourlyVariance / 4 : 0;
  const quotedVolume = volumeSince(market.feePool, asOf) * (market.liquidity ? price : 1);
  const feesPerHour = active ? quotedVolume * market.feeRate * feeShare : 0;
  return { active, lvrPerHour, feesPerHour, feesToLvr: lvrPerHour > 0 ? feesPerHour / lvrPerHour : null,
    feePool: market.feePoolSource, assumedPosition: market.position };
}

export function evaluateSignals(market, asOf) {
  if (!Number.isFinite(asOf)) throw new Error('A finite decision timestamp is required');
  const volatility = estimateVolatility(market.reference, asOf);
  const mood = marketMood(market.mood, asOf);
  const economics = feeAndLoss(market, volatility, asOf);
  const imbalance = leadingImbalance(market, asOf);
  const ratio = economics?.feesToLvr;
  const pullBack = typeof ratio === 'number' && ratio < 1;
  const proposedRangeHalfWidthBps = volatility
    ? Math.min(2500, Math.max(10, Math.ceil(2 * volatility.hourlySigma * 10_000))) : null;
  return { mode: 'historical-signal-replay', asOf: new Date(asOf).toISOString(), reference: market.referenceSource,
    volatility, economics, mood, imbalance,
    recommendation: { proposedRangeHalfWidthBps, pullBack, moodCapBps: mood.deploymentCapBps,
      proposedDeploymentCapBps: !volatility || !economics.active || pullBack || imbalance?.warning ? 0 : mood.deploymentCapBps } };
}
