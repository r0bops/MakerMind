// Deterministic score for one Hedera reduction candidate.
//
// The arithmetic is the shared Quant implementation in holding-score.mjs, which
// is part of the fingerprinted scoring module. The inputs are recorded with the
// candidate so verify-scoring/verify-hedera-scores can reproduce the exact
// versus-hold value without a model, clock or network read.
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

export function scoreReduction({ amount0, amount1, poolPriceBaseUnits, referencePriceBaseUnits,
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
