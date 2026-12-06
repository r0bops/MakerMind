import { historicalBacktest } from './historical-backtest.mjs';
import { evaluateSignals } from './market-signals.mjs';
import { MINUTE } from './recorded-market.mjs';

function round(value) {
  return value == null ? null : Number(value.toPrecision(8));
}

export function snapshotAt(market, recording, at) {
  const { checkpoint } = historicalBacktest(market, recording, false, at);
  const { reference, poolPrice, account } = checkpoint;
  const observed = evaluateSignals(market, at);
  const { noBuy, networkCost, swapCostBps } = recording.settings;
  const { position } = account;
  return {
    at: new Date(at).toISOString(), mark: round(reference.close), markAgeMinutes: (at - reference.at) / MINUTE,
    poolPrice: round(poolPrice), idleBase: round(account.idle.base), idleQuote: round(account.idle.quote),
    range: position ? { lower: round(position.lower), upper: round(position.upper) } : null,
    hourlyVolatilityBps: round(observed.volatility ? observed.volatility.hourlySigma * 10_000 : null),
    baselinePositionFeeToLvr: round(observed.economics?.feesToLvr),
    curveUsdtSharePct: round(observed.imbalance?.usdtSharePct), imbalanceWarning: observed.imbalance?.warning ?? false,
    v4VolumeShare: round(observed.imbalance?.v4Share), mood: observed.mood.state ?? 'unavailable',
    mintingClosed: Boolean(noBuy && at < Date.parse(noBuy.until)), buyCeiling: noBuy?.ceiling ?? null,
    networkCost, swapCostBps,
  };
}

export function candidateMenu(settings, snapshot) {
  const menu = { HOLD: null };
  if (snapshot.range) {
    menu.REDUCE_HALF = { type: 'REDUCE', reduceBps: 5000 };
    menu.REDUCE_ALL = { type: 'REDUCE', reduceBps: 10000 };
  }
  if (snapshot.idleBase > 0) menu.SELL_TO_20_PERCENT_BASE = { type: 'HEDGE', direction: 'SELL_BASE', targetBaseBps: 2000 };
  const cap = { calm: 8500, nervous: 6500, stressed: 4000, unavailable: 4000 }[snapshot.mood];
  const width = Math.ceil((snapshot.hourlyVolatilityBps ?? 0) * 2);
  menu.RECENTER = { type: 'RECENTER', halfWidthBps: Math.max(settings.ruleRangeBps, Math.min(width, 2500)),
    deployBps: Math.min(cap, 5000) };
  return menu;
}

export function fixedVeto(snapshot, terms) {
  if (!terms) return null;
  if (snapshot.markAgeMinutes > 5) return 'STALE_REFERENCE';
  if (terms.type === 'RECENTER' && snapshot.imbalanceWarning) return 'CURVE_IMBALANCE';
  if (terms.type === 'RECENTER' && snapshot.mintingClosed && Math.max(snapshot.mark, snapshot.poolPrice) > snapshot.buyCeiling) {
    return 'BUY_LIQUIDITY_ABOVE_CLOSED_ANCHOR';
  }
  return null;
}
