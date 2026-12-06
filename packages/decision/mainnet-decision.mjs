// Compare only the marginal units that move. The unchanged parts of both NFTs
// cancel out of the comparison. All values are USD micro-units.
import assert from 'node:assert/strict';
import { toQuantity } from 'ethers';
import { createRequire } from 'node:module';
import { sdkPositionAmounts } from './uniswap-sdk.mjs';
import { scoreAgainstHolding } from './holding-score.mjs';
import { decisionQuestions, DECISION_MODELS, loadOpenCodeKey, queryDecisionModel } from './decision-models.mjs';
import { deriveRiskVerdict, queryRiskOfficer, riskOfficerQuestions } from './risk-officer-review.mjs';
import { sha256 } from './trail.mjs';

const { encodeSqrtRatioX96 } = createRequire(import.meta.url)('@uniswap/v3-sdk');
const ceil = (a, b) => (a + b - 1n) / b;
function referenceInventory(units, range, market, eth, usdc) {
  const price = encodeSqrtRatioX96(
    String(10n ** BigInt(market.decimals[1]) * usdc),
    String(10n ** BigInt(market.decimals[0]) * eth)
  ).toString();
  const result = sdkPositionAmounts(BigInt(units), price, ...range);
  return [result.amount0, result.amount1];
}
function value(amounts, market, prices, up = false) {
  return amounts.reduce((a, n, i) => {
    const raw = BigInt(n) * prices[i],
      div = 100n * 10n ** BigInt(market.decimals[i]);
    return a + (up ? ceil(raw, div) : raw / div);
  }, 0n);
}
export function scoreMainnetShift(report, feeMicros) {
  const h = report.hederaVault.reduction,
    e = report.ethereumMint,
    { hedera, ethereum } = report.markets;
  assert(e.status === 'simulated' && e.action === 'increase', 'Destination simulation required');
  assert(typeof feeMicros === 'bigint' && feeMicros > 0n, 'A positive fee envelope is required');
  const eth = BigInt(report.references.ethTrade.priceBaseUnits),
    usdc = BigInt(report.references.usdcTrade.priceBaseUnits);
  assert(eth > 0n && usdc > 0n, 'Positive reference prices are required');
  const prices = [usdc, eth],
    sourceHold = referenceInventory(h.units, h.range, hedera, eth, usdc);
  const destinationLP = referenceInventory(e.simulation.liquidity, e.range, ethereum, eth, usdc);
  // Baseline owns the source LP and idle destination tokens. Charge estimated
  // foregone fees on one monotonic price move, and assume zero new LP fees.
  const inflow = sourceHold.map((n, i) => (n > BigInt(h.expected[i]) ? n - BigInt(h.expected[i]) : 0n));
  const tier = BigInt(hedera.fee);
  const foregone = ceil(value(inflow, hedera, prices, true) * tier, 1000000n - tier);
  const hold = value(sourceHold, hedera, prices, true) + value(e.simulation.used, ethereum, prices, true) + foregone;
  const projected = value(h.minimum, hedera, prices) + value(destinationLP, ethereum, prices);
  const score = scoreAgainstHolding(projected, hold, feeMicros);
  return {
    basis: 'Single move to the two Kraken reference prices, protected source minima, zero future destination fees',
    usdMicros: {
      hold: String(hold),
      projected: String(projected),
      foregoneFees: String(foregone),
      feeCap: String(feeMicros),
      versusHold: String(score.versusHold),
    },
  };
}

export async function attachPilotFeeCaps(report, { hedera, ethereum, hbarTrade }, now = Date.now) {
  const at = Math.floor(now() / 1000);
  assert(
    hbarTrade.snapshot?.startsWith('kraken:HBARUSD:trade:') &&
      hbarTrade.observationKind === 'provider-timestamp' &&
      hbarTrade.observedAt <= at &&
      at - hbarTrade.observedAt <= 120 &&
      BigInt(hbarTrade.priceBaseUnits) > 0n,
    'Missing a fresh HBAR fee price'
  );
  const [hPrice, ePrice] = await Promise.all([hedera('eth_gasPrice', []), ethereum('eth_gasPrice', [])]);
  const hp = 2n * BigInt(hPrice),
    ep = 2n * BigInt(ePrice);
  assert(hp > 0n && ep > 0n, 'Missing network fee prices');
  const h = report.hederaVault.reduction,
    e = report.ethereumMint;
  const groups = [
    [h.approve, 300000n, hp],
    [h.execute, 1500000n, hp],
    [e.mint, 450000n, ep],
    ...e.approvals.map((tx) => [tx, 100000n, ep]),
  ];
  for (const [tx, gas, price] of groups) {
    tx.gas = toQuantity(gas);
    tx.gasPrice = toQuantity(price);
  }
  const fees = groups.reduce(
    (sum, [tx, gas, price]) =>
      sum +
      ceil(
        gas * price * BigInt(tx.chainId === 295 ? hbarTrade.priceBaseUnits : report.references.ethTrade.priceBaseUnits),
        10n ** 20n
      ),
    0n
  );
  return {
    hbarTrade,
    totalUsdMicros: String(fees),
    basis: 'Legacy gas limits at twice the currently reported gas price on both networks',
  };
}

export async function reviewMainnetShift(
  report,
  { now = Date.now, analyst = queryDecisionModel, risk = queryRiskOfficer, apiKey = loadOpenCodeKey() } = {}
) {
  const score = report.quant;
  if (!score || BigInt(score.usdMicros.versusHold) <= 0n)
    return {
      outcome: 'HOLD',
      reason: score ? 'Costs exceed the projected gain' : 'A funded destination simulation is required',
    };
  const candidates = [
    { id: 'HOLD', description: 'Keep the source LP and the idle Ethereum inventory.' },
    { id: 'SHIFT', description: 'Reduce the exact source units and increase the existing destination NFT.' },
  ];
  const data = {
    kind: 'mainnet-two-venue-proposal',
    decisionId: sha256(report.rebalance),
    candidate: { id: 'SHIFT', versusHold: score.usdMicros.versusHold },
    score,
    proposed: report.rebalance,
    expiresAt: report.validUntil,
    source: {
      serial: report.hederaVault.reduction.serial,
      units: report.hederaVault.reduction.units,
      minimum: report.hederaVault.reduction.minimum,
      heartbeat: report.hederaVault.heartbeatDeadline,
      simulation: report.hederaVault.reduction.simulation,
    },
    destination: {
      tokenId: report.ethereumMint.tokenId,
      simulation: report.ethereumMint.simulation,
      minimum: report.ethereumMint.minimum,
    },
    evidence: {
      reference: report.references,
      checks: report.priceChecks,
      policy: report.policy,
      feeCap: report.feeEnvelope,
    },
  };
  const fresh = () => Number.isSafeInteger(report.validUntil) && now() / 1000 < report.validUntil;
  if (!fresh() || !apiKey) return { outcome: 'ESCALATE', reason: 'Fresh proposal and configured model key required' };
  try {
    const vote = await analyst({
      model: DECISION_MODELS[0],
      state: JSON.stringify(data),
      questions: decisionQuestions(candidates),
      apiKey,
    });
    if (vote.choice !== 'SHIFT' || vote.executeProbability < 0.5)
      return { outcome: 'HOLD', analyst: vote, reason: 'Analyst declined the move' };
    const state = { ...data, analyst: vote };
    const review = await risk({ state: JSON.stringify(state), questions: riskOfficerQuestions(state), apiKey });
    const verdict = deriveRiskVerdict({ state, answer: review });
    if (!fresh())
      return {
        outcome: 'ESCALATE',
        analyst: vote,
        risk: review,
        verdict,
        reason: 'The proposal expired during independent review',
      };
    return {
      outcome: verdict.status === 'APPROVE' ? 'OWNER_REVIEW' : verdict.status,
      analyst: vote,
      risk: review,
      verdict,
    };
  } catch {
    return { outcome: 'ESCALATE', reason: 'A required model review failed' };
  }
}
