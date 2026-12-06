import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { accountValue, accrueFees, openingAccounts, simulateAction } from './backtest-position.mjs';
import { evaluateSignals } from './market-signals.mjs';
import { HOUR, MINUTE, loadRecordedMarkets } from './recorded-market.mjs';

const BPS = 10_000;
const MAX_VOLUME_SHARE = 0.02;
const ISO = (at) => new Date(at).toISOString();
const names = ['hold', 'static', 'rule', 'makerMind'];

function centered(price, halfWidthBps, deployBps) {
  const width = halfWidthBps / BPS;
  return { type: 'RECENTER', lower: price * (1 - width), upper: price * (1 + width), deployBps };
}

function validateReplay(recording) {
  const { settings, actions } = recording;
  if (!Number.isFinite(settings.networkCost) || settings.networkCost < 0 ||
      !Number.isFinite(settings.swapCostBps) || settings.swapCostBps < 0 || settings.swapCostBps >= BPS ||
      !Number.isSafeInteger(settings.ruleRangeBps) || settings.ruleRangeBps <= 0 || settings.ruleRangeBps >= BPS) {
    throw new Error('Invalid replay cost or baseline policy');
  }
  let last = 0;
  const plans = new Map();
  for (const { at, analyst, risk } of actions) {
    const time = Date.parse(at);
    const { terms } = analyst;
    const integer = (n, maximum) => Number.isSafeInteger(n) && n > 0 && n <= maximum;
    const validTerms = terms.type === 'REDUCE' ? integer(terms.reduceBps, BPS) : terms.type === 'HEDGE'
      ? integer(terms.targetBaseBps, BPS - 1) && ['SELL_BASE', 'BUY_BASE'].includes(terms.direction)
      : terms.type === 'RECENTER' && integer(terms.halfWidthBps, BPS - 1) &&
      integer(terms.deployBps, BPS);
    if (!Number.isFinite(time) || time % MINUTE !== 0 || time <= last || !validTerms || !analyst.id || !analyst.reason ||
        risk.proposal !== analyst.id || !['APPROVE', 'VETO'].includes(risk.verdict) || !risk.reason) {
      throw new Error(`Invalid recorded decision at ${at}`);
    }
    last = time;
    plans.set(time, { analyst, risk });
  }
  if (new Set(actions.map(({ analyst }) => analyst.id)).size !== actions.length) throw new Error('Duplicate proposal ID');
  return plans;
}

function proposalAt(market, { analyst, risk }, reference, at) {
  if (risk.verdict !== 'APPROVE') return { status: 'VETOED', reason: risk.reason };
  if (at - reference.at > 5 * MINUTE) return { status: 'DECLINED', reason: 'STALE_REFERENCE' };
  const { guard = {}, terms } = analyst;
  if (reference.close < (guard.minMark ?? 0) || reference.close > (guard.maxMark ?? Infinity)) {
    return { status: 'DECLINED', reason: 'REFERENCE_OUTSIDE_LIMIT' };
  }
  if (guard.curveWarning && !evaluateSignals(market, at).imbalance?.warning) {
    return { status: 'DECLINED', reason: 'CURVE_WARNING_UNAVAILABLE' };
  }
  return { status: 'PENDING', at, terms: terms.type === 'RECENTER'
    ? centered(reference.close, terms.halfWidthBps, terms.deployBps) : terms, analyst };
}

function fillMaker(account, pending, candle, settings, seenFlow, cooldown) {
  const openedAt = candle.at - MINUTE;
  if (openedAt - pending.at > 15 * MINUTE) return { status: 'DECLINED', reason: 'NO_TIMELY_FILL' };
  const { minFill = 0, maxFill = Infinity } = pending.analyst.guard ?? {};
  if (candle.open < minFill || candle.open > maxFill) return { status: 'DECLINED', reason: 'FILL_OUTSIDE_LIMIT' };
  const canBuy = !cooldown || openedAt >= cooldown.until || candle.open <= cooldown.ceiling;
  const fill = simulateAction(account, pending.terms, candle.open, settings, canBuy);
  if (!fill) return { status: 'DECLINED', reason: 'INSUFFICIENT_INVENTORY_OR_BUY_RESTRICTED' };
  if (pending.terms.type === 'HEDGE' && fill.direction !== pending.terms.direction) {
    return { status: 'DECLINED', reason: 'TRADE_DIRECTION_CHANGED' };
  }
  // Historical volume does not prove depth. Require the modeled trade to stay below a small share of it.
  if (fill.tradedQuote > Math.max(0, seenFlow) * MAX_VOLUME_SHARE) {
    return { status: 'DECLINED', reason: 'TRADE_EXCEEDS_RECORDED_FLOW_LIMIT' };
  }
  return { status: 'FILLED', at: ISO(openedAt), price: candle.open, ...fill };
}

function hourCloses(series) {
  const bars = new Map();
  for (const candle of series) {
    const hour = Math.ceil(candle.at / HOUR) * HOUR;
    const previous = bars.get(hour);
    bars.set(hour, { hourEnding: ISO(hour), lastTradeMinuteClose: ISO(candle.at), close: candle.close,
      volumeQuote: (previous?.volumeQuote ?? 0) + candle.volume });
  }
  return [...bars.values()];
}

export function historicalBacktest(market, recording, includeSeries = false, through) {
  const plans = validateReplay(recording);
  const { settings } = recording;
  const first = market.feePool[0];
  const marketEnd = Math.min(market.feePool.at(-1).at, market.reference.at(-1).at);
  const end = through ?? marketEnd;
  if (through !== undefined && (!Number.isSafeInteger(through) || through % MINUTE !== 0 || through > marketEnd)) {
    throw new Error('Decision checkpoint falls outside the replay window');
  }
  if (end < first.at || market.reference[0].at > end) throw new Error('Market and reference history must overlap');
  const byTime = new Map(market.feePool.map((bar) => [bar.at, bar]));
  const accounts = openingAccounts(market.position, first.open);
  const events = [];
  const opened = { at: ISO(first.at - MINUTE), value: market.position.capital, versusHold: 0 };
  const worst = Object.fromEntries(names.map((name) => [name, opened]));
  const peak = Object.fromEntries(names.map(name => [name, opened.value]));
  const maxDrawdownPct = Object.fromEntries(names.map(name => [name, 0]));
  const endValues = {};
  const series = [];
  const flow = new Map();
  const cooldown = settings.noBuy ? { until: Date.parse(settings.noBuy.until), ceiling: settings.noBuy.ceiling } : null;
  let priorFlow = 0;
  let poolPrice = first.open;
  let reference = { at: first.at - MINUTE, close: first.open };
  let refIndex = 0;
  let makerPending;
  let rulePending;
  let lastRecenter = 0;
  let ruleMoves = 0;

  for (let at = first.at; at <= end; at += MINUTE) {
    const candle = byTime.get(at);
    priorFlow -= flow.get(at - 61 * MINUTE) ?? 0;
    if (candle) {
      if (makerPending) {
        const { next, ...fill } = fillMaker(accounts.makerMind, makerPending, candle, settings, priorFlow, cooldown);
        if (next) accounts.makerMind = next;
        events.push({ id: makerPending.analyst.id, ...fill });
        makerPending = undefined;
      }
      if (rulePending) {
        const terms = centered(candle.open, settings.ruleRangeBps, BPS);
        const fill = simulateAction(accounts.rule, terms, candle.open, settings);
        if (fill && fill.tradedQuote <= Math.max(0, priorFlow) * MAX_VOLUME_SHARE) {
          accounts.rule = fill.next;
          lastRecenter = candle.at - MINUTE;
          ruleMoves++;
        }
        rulePending = undefined;
      }
      poolPrice = candle.close;
      for (const account of Object.values(accounts)) accrueFees(account, candle, market.feeRate, market.position.feeShare);
      const quoteVolume = candle.volume * (candle.volumeInBase ? candle.close : 1);
      flow.set(at, quoteVolume);
      priorFlow += quoteVolume;
      const { lower, upper } = accounts.rule.position;
      if (at - lastRecenter >= HOUR && (poolPrice < lower || poolPrice >= upper)) rulePending = true;
    }
    while (market.reference[refIndex]?.at <= at) reference = market.reference[refIndex++];
    if (plans.has(at)) {
      if (makerPending) events.push({ id: makerPending.analyst.id, status: 'DECLINED', reason: 'SUPERSEDED_WHILE_WAITING' });
      const plan = plans.get(at);
      const result = proposalAt(market, plan, reference, at);
      events.push({ at: ISO(at), ...plan, status: result.status, ...(result.reason ? { reason: result.reason } : {}) });
      makerPending = result.status === 'PENDING' ? result : undefined;
      plans.delete(at);
    }
    const held = accounts.hold.idle.base * reference.close + accounts.hold.idle.quote;
    const values = {};
    for (const name of names) {
      const result = accountValue(accounts[name], poolPrice, reference.close, held);
      endValues[name] = { at: ISO(at), value: result.terminalValue, versusHold: result.versusHold };
      if (result.terminalValue < worst[name].value) worst[name] = endValues[name];
      peak[name] = Math.max(peak[name], result.terminalValue);
      const drawdown = (peak[name] - result.terminalValue) / peak[name];
      maxDrawdownPct[name] = Math.max(maxDrawdownPct[name], 100 * drawdown);
      values[name] = result.terminalValue;
    }
    if (includeSeries) series.push({ at: ISO(at), mark: reference.close, markAt: ISO(reference.at), poolPrice,
      hasCandle: Boolean(candle), ...values });
  }
  if (makerPending) events.push({ id: makerPending.analyst.id, status: 'DECLINED', reason: 'REPLAY_ENDED_BEFORE_FILL' });
  if (plans.size > 0) throw new Error('Recorded decision timestamp falls outside the replay window');
  return { mode: 'historical-backtest', event: recording.event, responseSource: recording.responseSource,
    market: market.feePoolSource, start: ISO(first.at - MINUTE), end: ISO(end), initialCapital: market.position.capital,
    minutes: (end - first.at) / MINUTE + 1, assumedPosition: market.position, settings, events, ruleMoves,
    strategies: Object.fromEntries(names.map((name) => [name, { worst: worst[name], final: endValues[name], maxDrawdownPct: maxDrawdownPct[name],
      feeIncome: accounts[name].fees, networkCost: accounts[name].networkCost, swapCost: accounts[name].swapCost }])),
    ...(through === undefined ? {} : { checkpoint: { poolPrice, reference, account: accounts.makerMind } }),
    ...(market.v3 && through === undefined ? { hourlyCloses: { v3: hourCloses(market.v3), v4: hourCloses(market.v4) } } : {}),
    ...(includeSeries ? { series } : {}) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , dataFolder, ...args] = process.argv;
  const shareArgument = args.find((arg) => arg.startsWith('--fee-share='));
  const recordingArgument = args.find((arg) => arg.startsWith('--recording='));
  const shareText = shareArgument?.slice('--fee-share='.length);
  const feeShare = shareText === undefined ? undefined : Number(shareText);
  if (!dataFolder || new Set(args).size !== args.length ||
      args.some((arg) => arg !== '--series' && arg !== shareArgument && arg !== recordingArgument) ||
      (shareArgument && (!shareText || !Number.isFinite(feeShare) || feeShare < 0 || feeShare > 1)) ||
      recordingArgument === '--recording=') {
    throw new Error('Usage: node historical-backtest.mjs <data folder> [--series] [--fee-share=0..1] [--recording=file]');
  }
  const markets = loadRecordedMarkets(dataFolder);
  const recordingFile = recordingArgument?.slice('--recording='.length) ??
    new URL('./fixtures/historical-agent-decisions.json', import.meta.url);
  const saved = JSON.parse(readFileSync(recordingFile, 'utf8'));
  const recordings = Array.isArray(saved) ? saved : saved.recordings;
  const results = recordings.map((recording) => {
    const market = markets[recording.event];
    const position = { ...market.position, feeShare: feeShare ?? market.position.feeShare };
    return historicalBacktest({ ...market, position }, recording, args.includes('--series'));
  });
  console.log(JSON.stringify(results, null, 2));
}
