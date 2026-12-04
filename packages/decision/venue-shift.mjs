import { reconcileExposure, reserveAfterVerifiedReduction } from './exposure-budget.mjs';
import { tokenUnits } from './price-mark.mjs';
import { inspectTestnetReduction } from './testnet-execution.mjs';
import { sha256 } from './trail.mjs';
import { prepareUniswapMint, reconcileUniswapMint, robinhoodPool } from './uniswap-v4-position.mjs';

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const ceil = (numerator, denominator) => (numerator + denominator - 1n) / denominator;
const SOURCE_VENUE = 'saucerswap-v2';
const DESTINATION_VENUE = 'robinhood-testnet:uniswap-v4';
export const sourceExposureId = ({ vault, serial }) => `${SOURCE_VENUE}:${vault}:${serial}`;

export function planVenueShift({ owner, valuation, source, destination, activity, expectedGain, totalCost, mint }) {
  assert(typeof owner === 'string' && owner.length && typeof valuation === 'string' && valuation.length &&
    /^0\.0\.\d+$/.test(source.vault) && tokenUnits(source.serial, 'SaucerSwap NFT serial') > 0n &&
    tokenUnits(source.exposure, 'source exposure') > 0n, 'Invalid venue shift mandate');
  const sourceVolume = tokenUnits(activity.saucerswap, 'source volume in USD micro-units');
  const destinationVolume = tokenUnits(activity.uniswap, 'destination volume in USD micro-units');
  const gain = tokenUnits(expectedGain, 'expected gain in USD micro-units');
  const cost = tokenUnits(totalCost, 'total cost in USD micro-units');
  if (destinationVolume <= sourceVolume) return { action: 'HOLD', reason: 'TARGET_VOLUME_NOT_HIGHER' };
  if (gain <= cost) return { action: 'HOLD', reason: 'COST_EXCEEDS_EXPECTED_GAIN' };

  const prepared = prepareUniswapMint(mint);
  assert(destination.idle.length === 2 && destination.usdUpperMarks.length === 2, 'Both Uniswap assets require a balance and mark');
  const decimals = [6n, 18n];
  const capValue = mint.caps.reduce((total, value, index) => {
    const cap = tokenUnits(value, 'mint token cap');
    const available = tokenUnits(destination.idle[index], 'idle Uniswap inventory');
    const mark = tokenUnits(destination.usdUpperMarks[index], 'token mark in USD micro-units');
    assert(cap <= available && mark > 0n, 'Destination idle inventory or mark does not cover the mint');
    return total + ceil(cap * mark, 10n ** decimals[index]);
  }, 0n);
  return { action: 'SHIFT', owner, valuation, source, activity, expectedGain, totalCost,
    destinationExposure: capValue.toString(), mint, transactions: prepared };
}

export async function stageVenueShift(pool, plan, reductionPath) {
  assert(plan.action === 'SHIFT', 'An approved venue shift is required');
  const source = await inspectTestnetReduction(reductionPath);
  assert(source.owner === plan.owner && source.vault === plan.source.vault && source.serial === plan.source.serial,
    'Verified Hedera reduction belongs to another owner or position');
  const before = tokenUnits(plan.source.exposure, 'source exposure');
  const after = ceil(before * BigInt(source.afterLiquidity), BigInt(source.beforeLiquidity));
  const reservation = { id: `${DESTINATION_VENUE}:shift:${source.transactionHash}`, venue: DESTINATION_VENUE,
    amount: plan.destinationExposure, kind: 'position', termsHash: sha256({ source, plan }) };
  const status = await reserveAfterVerifiedReduction(pool, { owner: plan.owner, valuation: plan.valuation,
    source: { id: sourceExposureId(source), venue: SOURCE_VENUE, beforeAmount: before.toString(), afterAmount: after.toString(),
      sequence: source.block, evidence: source.transactionHash }, destination: reservation });
  return { source, sourceRemainingExposure: after.toString(), reservation, status };
}

export async function reconcileVenueShift(pool, plan, staged, destinationRpc, destinationHash, { localFork = false } = {}) {
  const { source, reservation } = staged;
  assert(plan.action === 'SHIFT' && source.owner === plan.owner && reservation.amount === plan.destinationExposure &&
    reservation.id === `${DESTINATION_VENUE}:shift:${source.transactionHash}` && reservation.termsHash === sha256({ source, plan }),
  'The venue shift no longer matches its reservation');
  const destination = await reconcileUniswapMint(destinationRpc, plan.mint, destinationHash, { localFork });
  const evidenceHash = sha256({ source, destination });
  await reconcileExposure(pool, { owner: plan.owner, id: reservation.id, transactionId: destinationHash,
    finalAmount: reservation.amount, sequence: BigInt(destination.block).toString(), evidence: evidenceHash,
    expectedTermsHash: reservation.termsHash });
  const hcs = destination.execution === 'public-testnet' ? { type: 'VenueShift', version: 1, sourceTx: source.transactionHash,
    sourceTopic: source.topic, sourceSequence: source.sequence, destinationChainId: Number(robinhoodPool.chainId), destinationTx: destination.hash,
    destinationBlock: destination.blockHash, destinationPosition: destination.tokenId.toString(), evidenceHash } : null;
  return { source, destination, evidenceHash, hcs };
}
