// Deterministic score for one Hedera reduction candidate.
//
// The arithmetic is the shared Quant implementation in holding-score.mjs, which
// is part of the fingerprinted scoring module. The inputs are recorded with the
// candidate so verify-scoring/verify-hedera-scores can reproduce the exact
// versus-hold value without a model, clock or network read.
import { sqrtPriceFor } from './pool-price.mjs';
import { positionAmountsAt } from './uniswap-math.mjs';
import { scoreAgainstHolding } from './quant-scoring.mjs';

const integer = (value, name) => {
  try {
    const parsed = BigInt(value);
    if (parsed < 0n) throw new Error();
    return parsed;
  } catch {
    throw new Error(`${name} must be a non-negative integer`);
  }
};

export function reductionFeeBudget(config, rate, now) {
  if (!config.baseIsToken0 || config.base.decimals !== 6 || config.quote.decimals !== 6) return null;
  if (!rate || ![rate.cent_equivalent, rate.hbar_equivalent, rate.expiration_time].every(n => Number.isSafeInteger(n) && n > 0)
      || rate.expiration_time <= now) return null;
  const denominator = BigInt(rate.hbar_equivalent) * 10_000n;
  return { networkCost: String((BigInt(config.maxHbarFeeTinybars) * BigInt(rate.cent_equivalent) + denominator - 1n) / denominator),
    maxFeeTinybars: config.maxHbarFeeTinybars, exchangeRate: rate };
}

export function scoreFundedReduction({ liquidity, pool, custody, reference, feeBudget }) {
  const { amount0, amount1 } = positionAmountsAt(liquidity, BigInt(pool.sqrtPriceX96), custody.lower, custody.upper);
  const terminal = sqrtPriceFor(BigInt(reference.priceBaseUnits), true);
  const retained = positionAmountsAt(liquidity, terminal, custody.lower, custody.upper);
  return scoreReduction({ version: 2, amount0: String(amount0), amount1: String(amount1),
    retained0: String(retained.amount0), retained1: String(retained.amount1), feePips: pool.fee,
    referencePriceBaseUnits: reference.priceBaseUnits, ...feeBudget });
}

// New funded decisions compare withdrawn inventory and retained LP inventory
// at one terminal reference under a single monotonic move to that price.
export function scoreReduction(input) {
  if (input.version === 2) return scoreConvergence(input);
  if (input.version != null) throw new Error('Unknown reduction scoring version');
  return scoreHistoricalReduction(input);
}

function scoreConvergence(input) {
  const price = integer(input.referencePriceBaseUnits, 'reference price');
  const tier = integer(input.feePips, 'fee tier');
  const costs = integer(input.networkCost, 'network cost');
  if (!price || tier >= 1_000_000n || !costs) throw new Error('Invalid reduction price, fee tier or network cost');
  const amount0 = integer(input.amount0, 'amount0'), amount1 = integer(input.amount1, 'amount1');
  const retained0 = integer(input.retained0, 'retained0'), retained1 = integer(input.retained1, 'retained1');
  const value = (base, quote) => base * price / 100_000_000n + quote;
  const inflowValue = value(retained0 > amount0 ? retained0 - amount0 : 0n, retained1 > amount1 ? retained1 - amount1 : 0n);
  const divisor = 1_000_000n - tier;
  const foregoneFees = (inflowValue * tier + divisor - 1n) / divisor;
  const projectedValue = value(amount0, amount1);
  const holdValue = value(retained0, retained1) + foregoneFees;
  const { terminalValue, versusHold } = scoreAgainstHolding(projectedValue, holdValue, costs);
  return { input, output: { projectedValue: String(projectedValue), holdValue: String(holdValue),
    foregoneFees: String(foregoneFees), costs: String(costs), terminalValue: String(terminalValue), versusHold: String(versusHold) } };
}

function scoreHistoricalReduction({ amount0, amount1, poolPriceBaseUnits, referencePriceBaseUnits,
  costs = 0n } = {}) {
  const base = integer(amount0, 'amount0');
  const quote = integer(amount1, 'amount1');
  const poolPrice = integer(poolPriceBaseUnits, 'poolPriceBaseUnits');
  const referencePrice = integer(referencePriceBaseUnits, 'referencePriceBaseUnits');
  const fee = integer(costs, 'costs');
  if (poolPrice === 0n || referencePrice === 0n) throw new Error('A positive pool and reference price are required');
  // Both prices are quote per base with eight decimals. The result stays in the
  // quote token's base units, so the comparison never depends on floats.
  const projectedValue = base * poolPrice / 100_000_000n + quote;
  const holdValue = base * referencePrice / 100_000_000n + quote;
  const result = scoreAgainstHolding(projectedValue, holdValue, fee);
  const input = {
    amount0: base.toString(), amount1: quote.toString(),
    poolPriceBaseUnits: poolPrice.toString(), referencePriceBaseUnits: referencePrice.toString(),
    costs: fee.toString(),
  };
  const output = {
    projectedValue: projectedValue.toString(), holdValue: holdValue.toString(),
    costs: fee.toString(), terminalValue: result.terminalValue.toString(),
    versusHold: result.versusHold.toString(),
  };
  return { input, output };
}

export function verifyReductionScores(candidates = []) {
  const failures = [];
  for (const candidate of candidates) {
    if (!candidate?.scoreInput || !candidate?.scoreOutput) {
      failures.push(`${candidate?.id ?? 'candidate'} has no recorded scoring input/output`);
      continue;
    }
    const reproduced = scoreReduction(candidate.scoreInput);
    if (JSON.stringify(reproduced.output) !== JSON.stringify(candidate.scoreOutput)) {
      failures.push(`${candidate.id} does not reproduce: recorded ${JSON.stringify(candidate.scoreOutput)}, ` +
        `actual ${JSON.stringify(reproduced.output)}`);
    }
  }
  return { verified: failures.length === 0, failures };
}
