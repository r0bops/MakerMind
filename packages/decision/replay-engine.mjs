import { tokenUnits, validatePriceMark } from './price-mark.mjs';
import { positionAmounts } from './pool-price.mjs';
import { scoreAgainstHolding } from './quant-scoring.mjs';

const Q96 = 1n << 96n;
const BASIS_POINTS = 10_000n;

function integerSqrt(value) {
  if (value < 2n) return value;
  let root = 1n << BigInt(Math.ceil(value.toString(2).length / 2));
  for (let next = (root + value / root) / 2n; next < root; next = (root + value / root) / 2n) root = next;
  return root;
}

function inventory(liquidity, price, lower, upper) {
  const [usdc, stock] = positionAmounts(liquidity, price, lower, upper);
  return { usdc, stock };
}

function assets(value, name) {
  return { usdc: tokenUnits(value.usdc, `${name}.usdc`), stock: tokenUnits(value.stock, `${name}.stock`) };
}

function add(first, second) {
  return { usdc: first.usdc + second.usdc, stock: first.stock + second.stock };
}

function valueInUsdc({ usdc, stock }, mark, stockScale) {
  return usdc + stock * mark / stockScale;
}

export function replayDecision(fixture, scenario) {
  if (fixture.sourceMode !== 'replay' || fixture.pair.token0.symbol !== 'USDC' ||
      fixture.pair.token1.symbol !== 'tSTOCK' || fixture.pricePolicy.decimals !== fixture.pair.token0.decimals) {
    throw new Error('Expected a USDC/tSTOCK replay fixture with a USDC-denominated mark');
  }
  const { position } = fixture;
  const lower = tokenUnits(position.sqrtPriceLowerX96, 'sqrtPriceLowerX96');
  const upper = tokenUnits(position.sqrtPriceUpperX96, 'sqrtPriceUpperX96');
  const decisionPrice = tokenUnits(position.sqrtPriceX96, 'sqrtPriceX96');
  const liquidity = tokenUnits(position.liquidity, 'liquidity');
  const mark = tokenUnits(scenario.forecast.usdcPerStockBaseUnits, 'usdcPerStockBaseUnits');
  if (liquidity === 0n || lower === 0n || upper <= lower || decisionPrice === 0n || mark === 0n ||
      !Number.isSafeInteger(scenario.horizonSeconds) || scenario.horizonSeconds <= 0) {
    throw new Error('Invalid replay position, forecast, or horizon');
  }
  const stockScale = 10n ** BigInt(fixture.pair.token1.decimals);
  // Pool price is token1 per token0 in raw units. The forecast is token0 per whole token1.
  const horizonPrice = integerSqrt(Q96 * Q96 * stockScale / mark);
  const startingInventory = inventory(liquidity, decisionPrice, lower, upper);
  const idle = assets(position.idle, 'idle');
  const feeAssumption = assets(scenario.forecast.feesForFullPosition, 'feesForFullPosition');
  const verdict = validatePriceMark({ mark: scenario.mark, reference: scenario.reference,
    decisionAt: scenario.decisionAt, policy: fixture.pricePolicy });
  const heldAtStart = add(startingInventory, idle);
  const holdValue = valueInUsdc(heldAtStart, mark, stockScale);
  let chosen;
  const alternatives = [];

  for (const action of fixture.actions) {
    const bps = BigInt(action.reduceBps);
    if (bps < 0n || bps > BASIS_POINTS) throw new Error('Reduction must be between 0 and 10,000 basis points');
    const removedLiquidity = liquidity * bps / BASIS_POINTS;
    const remainingLiquidity = liquidity - removedLiquidity;
    const collected = inventory(removedLiquidity, decisionPrice, lower, upper);
    const remaining = inventory(remainingLiquidity, horizonPrice, lower, upper);
    const fees = {
      usdc: feeAssumption.usdc * remainingLiquidity / liquidity,
      stock: feeAssumption.stock * remainingLiquidity / liquidity,
    };
    const gas = tokenUnits(action.gasUsdcBaseUnits, 'gasUsdcBaseUnits');
    const otherCost = tokenUnits(action.otherCostUsdcBaseUnits, 'otherCostUsdcBaseUnits');
    const terminalAssets = add(add(idle, collected), add(remaining, fees));
    const payoff = scoreAgainstHolding(valueInUsdc(terminalAssets, mark, stockScale), holdValue, gas + otherCost);
    const veto = bps === 0n ? null : !verdict.valid ? verdict.reason :
      bps > BigInt(fixture.mandate.maxReductionBps) ? 'MANDATE_SIZE_LIMIT' :
      removedLiquidity === 0n ? 'EMPTY_REDUCTION' : null;
    const candidate = {
      id: action.id, removedLiquidity, remainingLiquidity, collected, remaining, fees, gas, otherCost,
      terminalAssets, ...payoff, veto,
    };
    alternatives.push(candidate);
    if (!veto && (!chosen || candidate.terminalValue > chosen.terminalValue ||
        (candidate.terminalValue === chosen.terminalValue && removedLiquidity < chosen.removedLiquidity))) chosen = candidate;
  }
  if (!chosen) throw new Error('The fixture must permit keeping the current position');

  return {
    mode: 'replay', fixture: fixture.id, scenario: scenario.id, snapshotBlock: position.snapshotBlock,
    decisionAt: scenario.decisionAt, horizonSeconds: scenario.horizonSeconds, serial: position.serial,
    ticks: position.ticks, startingInventory, idle, verdict, alternatives,
    benchmark: { description: 'Hold the same starting assets outside the LP', assets: heldAtStart, terminalValue: holdValue },
    decision: chosen.id,
  };
}
