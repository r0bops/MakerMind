import { Transaction, getAddress } from 'ethers';
import { claimExposureSigning, readExposureAction, readVenueShiftSettlement, reconcileExposure, reconcileVenueShiftExposure, recordExposureSubmission,
  reserveAfterVerifiedReduction } from './exposure-budget.mjs';
import { tokenUnits } from './price-mark.mjs';
import { inspectTestnetReduction } from './testnet-execution.mjs';
import { sha256 } from './trail.mjs';
import { preflightUniswapMint, prepareUniswapMint, reconcileUniswapMint, robinhoodPool } from './uniswap-v4-position.mjs';

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const ceil = (numerator, denominator) => (numerator + denominator - 1n) / denominator;
const SOURCE_VENUE = 'saucerswap-v2';
const DESTINATION_VENUE = 'robinhood-testnet:uniswap-v4';
export const sourceExposureId = ({ vault, serial }) => `${SOURCE_VENUE}:${vault}:${serial}`;

async function checkDestinationOwner(owner, recipient) {
  const response = await fetch(`https://testnet.mirrornode.hedera.com/api/v1/accounts/${owner}`,
    { signal: AbortSignal.timeout(12_000) });
  assert(response.ok, `Hedera owner lookup returned HTTP ${response.status}`);
  const account = await response.json();
  assert(account.account === owner && account.evm_address && getAddress(account.evm_address) === getAddress(recipient),
    'Uniswap recipient must match the verified Hedera owner EVM address');
}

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
  return { action: 'SHIFT', owner, valuation, source, destination, activity, expectedGain, totalCost,
    destinationExposure: capValue.toString(), mint, transactions: prepared };
}

function validateShift(plan) {
  assert(plan.action === 'SHIFT' && sha256(planVenueShift(plan)) === sha256(plan),
    'Venue shift differs from the plan calculated from its inputs');
}

export async function stageVenueShift(pool, plan, reductionPath, { localFork = false } = {}) {
  validateShift(plan);
  const source = await inspectTestnetReduction(reductionPath);
  assert(source.owner === plan.owner && source.vault === plan.source.vault && source.serial === plan.source.serial,
    'Verified Hedera reduction belongs to another owner or position');
  if (!localFork) await checkDestinationOwner(source.owner, plan.mint.owner);
  const execution = localFork ? 'local-fork' : 'public-testnet';
  const before = tokenUnits(plan.source.exposure, 'source exposure');
  const after = ceil(before * BigInt(source.afterLiquidity), BigInt(source.beforeLiquidity));
  const reservation = { id: `${DESTINATION_VENUE}:shift:${source.transactionHash}`, venue: DESTINATION_VENUE,
    amount: plan.destinationExposure, kind: 'position', termsHash: sha256({ source, plan, execution }) };
  const status = await reserveAfterVerifiedReduction(pool, { owner: plan.owner, valuation: plan.valuation,
    source: { id: sourceExposureId(source), venue: SOURCE_VENUE, beforeAmount: before.toString(), afterAmount: after.toString(),
      sequence: source.block, evidence: source.transactionHash }, destination: reservation });
  return { source, sourceRemainingExposure: after.toString(), reservation, status, execution };
}

function boundVenueShift(plan, staged, localFork) {
  validateShift(plan);
  const { source, reservation, execution } = staged;
  assert(execution === (localFork ? 'local-fork' : 'public-testnet') && source.owner === plan.owner &&
    reservation.amount === plan.destinationExposure && reservation.venue === DESTINATION_VENUE &&
    reservation.id === `${DESTINATION_VENUE}:shift:${source.transactionHash}` && reservation.termsHash === sha256({ source, plan, execution }),
  'The venue shift no longer matches its reservation');
  return { owner: plan.owner, id: reservation.id, termsHash: reservation.termsHash };
}

async function readVenueShift(pool, plan, staged, localFork) {
  const reference = boundVenueShift(plan, staged, localFork);
  const entry = await readExposureAction(pool, reference);
  assert(entry?.termsHash === reference.termsHash && entry.venue === DESTINATION_VENUE,
    'The venue shift has no matching ledger reservation');
  return { reference, entry };
}

export async function prepareVenueShiftMint(pool, plan, staged, destinationRpc, { localFork = false } = {}) {
  const { reference, entry } = await readVenueShift(pool, plan, staged, localFork);
  if (entry.transactionId) return { state: entry.state, hash: entry.transactionId };
  const preflight = await preflightUniswapMint(destinationRpc, plan.mint);
  if (preflight.blockers.length) return { state: 'BLOCKED', preflight };
  const claimed = await claimExposureSigning(pool, reference);
  assert(claimed || entry.state === 'signing', 'The venue shift did not obtain its signing claim');
  return { state: 'SIGNING', chainId: Number(preflight.chainId), from: preflight.owner, transaction: preflight.mint,
    gasEstimate: preflight.gasEstimate };
}

export async function journalVenueShiftMint(pool, plan, staged, raw, { localFork = false } = {}) {
  const { reference, entry } = await readVenueShift(pool, plan, staged, localFork);
  const signed = Transaction.from(raw);
  const expected = plan.transactions.mint;
  const owner = getAddress(plan.mint.owner);
  assert(signed.hash && signed.chainId === robinhoodPool.chainId && signed.from === owner && signed.to === getAddress(expected.to) &&
    signed.data === expected.data && signed.value === BigInt(expected.value), 'Signed Uniswap transaction differs from the reserved mint');
  if (entry.transactionId) {
    assert(entry.transactionId === signed.hash, 'A different transaction is already journaled for this venue shift');
    return { state: entry.state, hash: signed.hash };
  }
  await recordExposureSubmission(pool, { ...reference, transactionId: signed.hash });
  return { state: 'submitted', hash: signed.hash };
}

export async function reconcileVenueShift(pool, plan, staged, destinationRpc, destinationHash, { localFork = false, verifyOnly = false } = {}) {
  assert(!verifyOnly || !localFork, 'Public audit evidence requires a public testnet settlement');
  const { reference, entry } = await readVenueShift(pool, plan, staged, localFork);
  const { source, reservation } = staged;
  const hash = destinationHash ?? entry.transactionId;
  assert(hash && hash.toLowerCase() === entry.transactionId, 'The destination transaction does not match the venue shift journal');
  const destination = await reconcileUniswapMint(destinationRpc, plan.mint, hash, { localFork });
  const evidenceHash = sha256({ source, destination });
  const settlement = { ...reference, transactionId: hash, finalAmount: reservation.amount,
    sequence: BigInt(destination.block).toString(), evidence: evidenceHash, expectedTermsHash: reference.termsHash };
  const hcs = destination.execution === 'public-testnet' ? { type: 'VenueShift', version: 1, sourceTx: source.transactionHash,
    sourceTopic: source.topic, sourceSequence: source.sequence, destinationChainId: Number(robinhoodPool.chainId), destinationTx: destination.hash,
    destinationBlock: destination.blockHash, destinationPosition: destination.tokenId.toString(), evidenceHash } : null;
  const movement = { sourceTx: source.transactionHash, tokenId: destination.tokenId.toString(), hcs };
  if (verifyOnly) {
    const recorded = await readVenueShiftSettlement(pool, reference);
    assert(destination.execution === 'public-testnet' && recorded?.sourceTx === movement.sourceTx &&
      recorded.destinationTx === hash && recorded.tokenId === movement.tokenId && recorded.exposure === settlement.finalAmount,
    'Reconcile the public mint in the exposure ledger before preparing or verifying the HCS audit');
  } else if (destination.execution === 'public-testnet') {
    await reconcileVenueShiftExposure(pool, settlement, movement);
  } else {
    await reconcileExposure(pool, settlement);
  }
  return { source, destination, evidenceHash, hcs };
}
