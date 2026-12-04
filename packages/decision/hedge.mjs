import { tokenUnits, validatePriceMark } from './price-mark.mjs';

const BPS = 10_000n;
const ceil = (a, b) => (a + b - 1n) / b;
const floorAtZero = (n) => n < 0n ? 0n : n;

function mix({ base, quote }, price, scale) {
  const baseValue = base * price;
  const total = baseValue + quote * scale;
  return { numerator: baseValue * BPS, total, bps: total === 0n ? null : baseValue * BPS / total };
}

function afterSwap(balances, direction, input, output) {
  return direction === 'SELL_BASE' ? { base: balances.base - input, quote: balances.quote + output }
    : { base: balances.base + output, quote: balances.quote - input };
}

export async function sizeHedge({ balances: amounts, price, mandate, routes }) {
  const validity = validatePriceMark(price);
  if (!validity.valid) return { action: 'HOLD', reason: validity.reason, routes: [] };
  const { decimals, targetBaseBps, bandBps, slippageBps, maxQuoteLossBps, stressMoveBps } = mandate;
  if (![decimals, targetBaseBps, bandBps, slippageBps, maxQuoteLossBps, stressMoveBps].every(Number.isSafeInteger) ||
      decimals < 0 || decimals > 18 || bandBps <= 0 || targetBaseBps - bandBps <= 0 || targetBaseBps + bandBps >= 10_000 ||
      slippageBps < 0 || maxQuoteLossBps < slippageBps || maxQuoteLossBps >= 10_000 || stressMoveBps <= 0 || stressMoveBps > 10_000) {
    throw new Error('Invalid hedge mandate');
  }
  const balances = { base: tokenUnits(amounts.base, 'base balance'), quote: tokenUnits(amounts.quote, 'quote balance') };
  const mark = BigInt(price.reference.priceBaseUnits);
  const scale = 10n ** BigInt(decimals);
  const lower = BigInt(targetBaseBps - bandBps);
  const upper = BigInt(targetBaseBps + bandBps);
  const before = mix(balances, mark, scale);
  if (before.total === 0n || (before.numerator >= lower * before.total && before.numerator <= upper * before.total)) {
    return { action: 'HOLD', reason: 'WITHIN_BAND', beforeBps: before.bps, routes: [] };
  }
  const selling = before.numerator > upper * before.total;
  const direction = selling ? 'SELL_BASE' : 'BUY_BASE';
  const available = selling ? balances.base : balances.quote;
  const step = tokenUnits(mandate.inputIncrement, 'input increment');
  const limit = tokenUnits(mandate.maxInput, 'maximum input');
  if (step === 0n || limit === 0n) throw new Error('Hedge input bounds must be positive');
  const offside = (q) => selling ? q.numerator > upper * q.total : q.numerator < lower * q.total;
  const inside = (q) => q.total > 0n && q.numerator >= lower * q.total && q.numerator <= upper * q.total;

  const candidates = await Promise.all(routes.map(async ({ id, quote, fee, unavailable }) => {
    if (unavailable) return { id, reason: unavailable };
    const feeCost = tokenUnits(fee, 'network fee in quote units');
    const sample = async (lots) => {
      const input = lots * step;
      const output = tokenUnits(await quote(direction, input), 'quote output');
      const minOutput = ceil(output * (BPS - BigInt(slippageBps)), BPS);
      return { input, output, minOutput, worstMix: mix(afterSwap(balances, direction, input, minOutput), mark, scale) };
    };
    let bound = (limit < available ? limit : available) / step;
    if (bound === 0n) return { id, reason: 'INSUFFICIENT_INVENTORY' };
    let best = await sample(bound);
    if (offside(best.worstMix)) return { id, reason: 'BAND_UNREACHABLE_WITHIN_CAP' };
    let low = 1n;
    while (low < bound) {
      const middle = (low + bound) / 2n;
      const candidate = await sample(middle);
      if (offside(candidate.worstMix)) low = middle + 1n;
      else { bound = middle; best = candidate; }
    }
    const { input, output, minOutput } = best;
    const expected = mix(afterSwap(balances, direction, input, output), mark, scale);
    if (!inside(best.worstMix) || !inside(expected) || minOutput === 0n) return { id, reason: 'BAND_UNREACHABLE_WITHIN_CAP' };
    const paid = selling ? input * mark : input * scale;
    const received = selling ? output * scale : output * mark;
    const receivedAtMinimum = selling ? minOutput * scale : minOutput * mark;
    if (receivedAtMinimum * BPS < paid * (BPS - BigInt(maxQuoteLossBps))) return { id, reason: 'QUOTE_LOSS_LIMIT' };
    const tradingLoss = ceil(floorAtZero(paid - received), scale);
    const worstCost = feeCost + ceil(floorAtZero(paid - receivedAtMinimum), scale);
    const avoidedRisk = (selling ? paid : receivedAtMinimum) * BigInt(stressMoveBps) / (BPS * scale);
    const netBenefit = avoidedRisk - worstCost;
    return { id, direction, input, output, minOutput, beforeBps: before.bps, expectedBps: expected.bps,
      worstBps: best.worstMix.bps, tradingLoss, feeCost, worstCost, avoidedRisk, netBenefit,
      reason: netBenefit > 0n ? null : 'COST_EXCEEDS_RISK_REDUCTION' };
  }));
  const selected = candidates.filter((candidate) => !candidate.reason).reduce((best, candidate) =>
    !best || candidate.netBenefit > best.netBenefit ? candidate : best, null);
  return { action: selected ? 'SWAP' : 'HOLD', reason: selected ? null :
    candidates.some(({ reason }) => reason === 'COST_EXCEEDS_RISK_REDUCTION') ? 'COST_EXCEEDS_RISK_REDUCTION' : 'NO_ELIGIBLE_ROUTE',
  beforeBps: before.bps, selected, routes: candidates };
}
