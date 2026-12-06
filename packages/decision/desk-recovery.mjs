// Submission reconciliation for the restricted Hedera executor.
//
// The signed bytes and Hedera transaction ID are journaled before broadcast.
// Once they exist, a timeout, duplicate response or mirror gap is ambiguous:
// the original transaction ID is the only safe reconciliation key. A late
// success is accepted and never replaced. A transaction that is not indexed
// after its validity window remains an unresolved submission until an operator
// verifies the original ID.
import { Interface, getAddress } from 'ethers';

import { STANDING_REDUCTION } from './desk-mandate.mjs';

const TERMS = 'tuple(uint256 serial,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline)';
export const REDUCTION_ABI = new Interface([
  `function executeMandateReduction(${TERMS} terms) returns ((uint128 remainingLiquidity,uint256 amount0Decreased,uint256 amount1Decreased,uint256 amount0Collected,uint256 amount1Collected))`,
  `function executeReduction(uint256 nonce,${TERMS} terms)`,
  'event PositionReduced(uint256 indexed serial,uint256 indexed nonce,uint128 removedLiquidity,(uint128 remainingLiquidity,uint256 amount0Decreased,uint256 amount1Decreased,uint256 amount0Collected,uint256 amount1Collected) result)',
]);
const REDUCTION_TOPIC = REDUCTION_ABI.getEvent('PositionReduced').topicHash;
const HASH = /^0x[\da-f]{64}$/i;
const NATIVE = /^0\.0\.\d+@(\d{10})\.(\d{9})$/;
const ACCOUNT = /^0\.0\.\d+$/;
const same = (left, right) => typeof left === 'string' && typeof right === 'string' &&
  left.toLowerCase() === right.toLowerCase();
const bigint = (value, name) => {
  try { return BigInt(value); } catch { throw new Error(`${name} is not an integer`); }
};
export const nativeTransactionId = (id) => id.replace('@', '-').replace(/\.(\d{9})$/, '-$1');
const longZero = (account) => getAddress('0x' + BigInt(account.split('.')[2]).toString(16).padStart(40, '0'));

export function executionCalldata(decision) {
  const terms = {
    serial: BigInt(decision.terms.serial), liquidity: BigInt(decision.terms.liquidity),
    amount0Min: BigInt(decision.terms.amount0Min), amount1Min: BigInt(decision.terms.amount1Min),
    deadline: BigInt(decision.terms.deadline),
  };
  return decision.proposal?.authorization === STANDING_REDUCTION
    ? REDUCTION_ABI.encodeFunctionData('executeMandateReduction', [terms])
    : REDUCTION_ABI.encodeFunctionData('executeReduction', [BigInt(decision.terms.nonce), terms]);
}

export function classifySubmission({ decision, receipt = null, now = Math.floor(Date.now() / 1000),
  lookupError = null, validDurationSeconds = 120, indexingGraceSeconds = 90 } = {}) {
  if (!decision) return { state: 'missing-decision' };
  if (decision.receipt) {
    return { state: decision.receipt.status === 'SUCCESS' ? 'confirmed-success' : 'confirmed-failure',
      transactionId: decision.receipt.transactionId, resolved: true };
  }
  if (!decision.submission) {
    if (decision.status === 'submitting') return { state: 'pending-journal', resolved: false, safeToReplace: true };
    if (decision.status === 'submitted') return { state: 'missing-journal', resolved: false, safeToReplace: false };
    return { state: 'not-submitted', resolved: false, safeToReplace: decision.status === 'approved' };
  }
  const transactionId = decision.submission.transactionId;
  if (receipt) {
    if (receipt.result === 'SUCCESS') return { state: 'confirmed-success', transactionId, resolved: true };
    if (receipt.result && receipt.result !== 'UNKNOWN') {
      return { state: 'confirmed-failure', transactionId, resolved: true, result: receipt.result };
    }
    return { state: 'pending-consensus', transactionId, resolved: false, safeToReplace: false };
  }
  if (lookupError) return { state: 'unresolved-lookup', transactionId, resolved: false, safeToReplace: false,
    error: lookupError, retryAfterSeconds: 5 };
  const match = NATIVE.exec(transactionId);
  const validStart = match ? Number(match[1]) : Math.floor(Date.parse(decision.submission.recordedAt ?? 0) / 1000);
  if (!Number.isSafeInteger(validStart) || validStart <= 0) {
    return { state: 'unresolved-lookup', transactionId, resolved: false, safeToReplace: false,
      error: 'The journaled transaction ID has no valid start time' };
  }
  const validUntil = validStart + validDurationSeconds;
  const indexUntil = validUntil + indexingGraceSeconds;
  if (now < validUntil) return { state: 'pending-consensus', transactionId, resolved: false, safeToReplace: false,
    validUntil, retryAfterSeconds: Math.max(5, validUntil - now) };
  if (now < indexUntil) return { state: 'indexing-delay', transactionId, resolved: false, safeToReplace: false,
    indexUntil, retryAfterSeconds: Math.max(5, indexUntil - now) };
  return { state: 'expired-submission', transactionId, resolved: false, safeToReplace: false,
    expiredAt: indexUntil, note: 'Do not replace this transaction. Verify the original Hedera transaction ID before any new authorization.' };
}

function verifyReceiptIdentity({ receipt, decision, vaultAddress, executor }) {
  if (!receipt || !HASH.test(receipt.hash ?? '')) throw new Error('A Hedera receipt with a transaction hash is required');
  if (receipt.contract_id !== decision.vault || !same(receipt.to, vaultAddress)) {
    throw new Error('The receipt was not produced by the selected vault');
  }
  const expected = executionCalldata(decision);
  if (!same(receipt.function_parameters, expected)) throw new Error('The receipt calldata differs from the approved reduction');
  const callers = [executor?.id ? longZero(executor.id) : null, executor?.address].filter(Boolean);
  if (!callers.some((caller) => same(receipt.from, caller))) {
    throw new Error('The receipt caller is not the restricted executor');
  }
}

export function verifyReductionReceipt({ receipt, decision, vaultAddress, executor }) {
  if (!receipt || receipt.result !== 'SUCCESS') {
    throw new Error('A successful Hedera receipt with a transaction hash is required');
  }
  verifyReceiptIdentity({ receipt, decision, vaultAddress, executor });
  const events = (receipt.logs ?? []).filter((log) => same(log.address, vaultAddress) && log.topics?.[0] === REDUCTION_TOPIC);
  if (events.length !== 1) throw new Error('The receipt must contain exactly one PositionReduced event');
  const event = REDUCTION_ABI.parseLog(events[0]).args;
  if (event.serial !== BigInt(decision.terms.serial) || event.nonce !== BigInt(decision.terms.nonce) ||
      event.removedLiquidity !== BigInt(decision.terms.liquidity)) {
    throw new Error('The PositionReduced event differs from the approved serial, nonce or liquidity');
  }
  const remaining = event.result.remainingLiquidity;
  const decreased = [event.result.amount0Decreased, event.result.amount1Decreased];
  const collected = [event.result.amount0Collected, event.result.amount1Collected];
  if (decreased.some((value) => value < 0n) || collected.some((value) => value < 0n)) {
    throw new Error('The PositionReduced event contains negative amounts');
  }
  return {
    transactionId: decision.submission?.transactionId,
    status: 'SUCCESS', result: receipt.result, hash: receipt.hash,
    block: receipt.block_number == null ? null : String(receipt.block_number),
    timestamp: receipt.timestamp == null ? null : String(receipt.timestamp),
    settlement: {
      serial: event.serial.toString(), nonce: event.nonce.toString(),
      removedLiquidity: event.removedLiquidity.toString(), remainingLiquidity: remaining.toString(),
      decreased: decreased.map(String), collected: collected.map(String),
    },
  };
}

export async function reconcileDeskSubmission({
  database, owner, id, readReceipt, now = Math.floor(Date.now() / 1000),
  validDurationSeconds = 120, indexingGraceSeconds = 90, claimGraceSeconds = 120, vaultAddress, executor,
} = {}) {
  if (typeof readReceipt !== 'function') throw new Error('A receipt reader is required');
  const decision = await database.read({ owner, id });
  if (!decision) throw new Error('Unknown owner decision');
  if (decision.receipt) return { state: decision.receipt.status === 'SUCCESS' ? 'confirmed-success' : 'confirmed-failure',
    decision, resolved: true };
  if (!decision.submission) {
    const classified = classifySubmission({ decision, now, validDurationSeconds, indexingGraceSeconds });
    if (classified.state === 'pending-journal') {
      const claimedAt = decision.claimedAt ? Date.parse(decision.claimedAt) / 1000 : 0;
      if (claimedAt > 0 && now - claimedAt >= claimGraceSeconds) {
        const recovered = await database.recoverClaim({ owner, id,
          staleBefore: new Date((now - claimGraceSeconds) * 1000).toISOString() });
        return { state: 'recovered-before-journal', resolved: false, decision: recovered,
          note: 'No signed bytes exist; the claim was released for a fresh proposal review.' };
      }
    }
    return { ...classified, decision };
  }
  let receipt = null;
  let lookupError = null;
  try {
    receipt = await readReceipt(decision.submission.transactionId);
  } catch (error) {
    lookupError = error.message;
  }
  const classified = classifySubmission({ decision, receipt, now, lookupError, validDurationSeconds, indexingGraceSeconds });
  if (receipt && (classified.state === 'confirmed-success' || classified.state === 'confirmed-failure')) {
    if (classified.state === 'confirmed-success') {
      const verified = verifyReductionReceipt({ receipt, decision, vaultAddress, executor });
      const settled = await database.reconcile({ owner, id, receipt: verified });
      return { ...classified, decision: settled, receipt: verified, resolved: true };
    }
    verifyReceiptIdentity({ receipt, decision, vaultAddress, executor });
    const failed = await database.reconcile({ owner, id, receipt: {
      transactionId: decision.submission.transactionId, status: 'FAILED', hash: receipt.hash,
      block: receipt.block_number ?? null, timestamp: receipt.timestamp ?? null, result: receipt.result ?? 'FAILED',
    } });
    return { ...classified, decision: failed, resolved: true };
  }
  const reconciliation = {
    state: classified.state, checkedAt: new Date(now * 1000).toISOString(),
    transactionId: decision.submission.transactionId,
    validUntil: classified.validUntil ?? null, indexUntil: classified.indexUntil ?? null,
    expiredAt: classified.expiredAt ?? null, retryAfterSeconds: classified.retryAfterSeconds ?? null,
    safeToReplace: false, error: classified.error ?? null, note: classified.note ?? null,
  };
  const updated = await database.recordReconciliation({ owner, id, reconciliation });
  return { ...classified, decision: updated, reconciliation };
}

export { ACCOUNT, HASH, longZero };
