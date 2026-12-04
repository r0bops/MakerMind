import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { sizeHedge } from './hedge.mjs';
import { parsePrice } from './pool-price.mjs';

const read = (file) => JSON.parse(readFileSync(new URL('./fixtures/' + file, import.meta.url), 'utf8'));
const AMOUNT_SCALE = 1000000n;
const BPS = 10000n;

// Use the mandate, stress range and costs already exercised in the testnet hedge.
// Only the recorded trade path changes between the shock and out-of-sample windows.
const inventory = { base: '40158964', quote: '15774048' };
const mandate = { decimals: 6, targetBaseBps: 6000, bandBps: 500, slippageBps: 20, maxQuoteLossBps: 200,
  stressMoveBps: 1000, inputIncrement: '1000', maxInput: '10000000' };
const fee = 120000n;
const softStressBps = 25;
const FIXED_SALE_BPS = 1000n;
const MARK_TO_QUOTE_PIPS = 991240n;
const markUnits = ({ priceUsdPerUsdc }) => parsePrice(priceUsdPerUsdc) / 100n;

export async function compareRiskPolicies({ id, opening, closing }) {
  const start = markUnits(opening);
  const end = markUnits(closing);
  const decisionAt = Number(BigInt(opening.tradeAtUnixNs) / 1000000000n);
  if (BigInt(closing.tradeAtUnixNs) <= BigInt(opening.tradeAtUnixNs)) throw new Error('The closing trade must follow the opening trade');
  const reference = { source: 'Kraken recorded USDC/USD', snapshot: 'trade:' + opening.tradeId,
    priceBaseUnits: start.toString(), decimals: 6, observedAt: decisionAt };
  const price = { decisionAt, reference, policy: { source: 'simulated-book', decimals: 6, maxAgeSeconds: 60, maxDivergenceBps: 100 },
    mark: { ...reference, source: 'simulated-book', snapshot: 'from-trade:' + opening.tradeId } };
  const expected = (input) => input * start * MARK_TO_QUOTE_PIPS / (AMOUNT_SCALE * AMOUNT_SCALE);
  const routes = [{ id: 'fixed execution ratio', fee: fee.toString(), quote: async (side, input) => {
    if (side !== 'SELL_BASE') throw new Error('The spot replay only models a base sale');
    return expected(input).toString();
  } }];
  const inputs = { balances: inventory, price, mandate, routes };
  const rules = await sizeHedge(inputs);
  const challenge = await sizeHedge({ ...inputs, mandate: { ...mandate, stressMoveBps: softStressBps } });
  const hasVeto = rules.action === 'SWAP' && challenge.reason === 'COST_EXCEEDS_RISK_REDUCTION';
  const agent = hasVeto ? { action: 'HOLD', reason: 'BENEFIT_UNDER_SMALLER_MOVE_DOES_NOT_COVER_COSTS' } : rules;
  const endingValue = (input) => {
    const remaining = BigInt(inventory.base) - input;
    const idle = BigInt(inventory.quote) + expected(input);
    return remaining * end / AMOUNT_SCALE + idle - (input > 0n ? fee : 0n);
  };
  const values = { hold: endingValue(0n), fixed10Percent: endingValue(BigInt(inventory.base) * FIXED_SALE_BPS / BPS),
    rules: endingValue(rules.selected?.input ?? 0n), riskOfficer: endingValue(agent.selected?.input ?? 0n) };
  const max = Object.values(values).reduce((a, b) => a >= b ? a : b);
  const winners = Object.entries(values).filter(([, value]) => value === max).map(([policy]) => policy);
  return { id, opening, closing, baseCaseStressBps: mandate.stressMoveBps, challengeStressBps: softStressBps,
    rules: { action: rules.action, estimatedMargin: rules.selected?.netBenefit ?? null },
    riskOfficer: { action: agent.action, reason: agent.reason, challengedMargin: challenge.routes.find(({ id }) => id === routes[0].id)?.netBenefit ?? null },
    values, winners };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const market = read('usdc-depeg-kraken-2023-03.json');
  const heldOut = read('usdc-risk-holdout-kraken-2023-03.json');
  const results = await Promise.all([
    compareRiskPolicies({ id: 'in-sample-shock', opening: market.points.find(({ tradeId }) => tradeId === '6708660'),
      closing: market.points.find(({ tradeId }) => tradeId === '6736258') }),
    compareRiskPolicies({ id: 'post-event-holdout', opening: heldOut.points[0], closing: heldOut.points.at(-1) }),
  ]);
  console.log(JSON.stringify(results, (_, value) => typeof value === 'bigint' ? value.toString() : value, 2));
}
