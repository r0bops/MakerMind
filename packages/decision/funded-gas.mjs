import { id, isHexString } from 'ethers';
import rates from './fixtures/funded-gas-prices.json' with { type: 'json' };

// Every native fee must match its own historical observation, including zero fees.
export function historicalGasCost(asset, costs) {
  const records = rates[asset];
  if (!records || costs?.status !== 'complete' || costs.transactions?.length !== records.length) return null;
  const observed = new Map(costs.transactions.map(tx => [tx.hash, tx]));
  let microUsd = 0n;
  let native = 0n;
  for (const record of records) {
    const raw = observed.get(record.hash)?.[asset === 'ETH' ? 'feeWei' : 'tinybar'];
    if (raw == null || String(raw) !== record.nativeRaw) return null;
    const denominator = BigInt(record.nativeDenominator);
    microUsd += (BigInt(raw) * BigInt(record.microUsdNumerator) + denominator / 2n) / denominator;
    native += BigInt(raw);
  }
  if (String(native) !== costs.native?.[asset === 'ETH' ? 'wei' : 'tinybar']) return null;
  return { microUsd, conversion: { source: asset === 'ETH' ? 'Coinbase ETH-USD completed minute closes' : 'Hedera consensus exchange rates',
    receipts: records.map(({ hash, source, at }) => ({ hash, source, at })) } };
}

// Only the registered position-action receipts are in scope. A swap in one of
// them needs its own fee attribution; a pool fee tier alone is not an expense.
const swapTopics = new Set([
  'Swap(address,uint256,uint256,uint256,uint256,address)',
  'Swap(address,address,int256,int256,uint160,uint128,int24)',
  'Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)',
].map(signature => id(signature)));

export function receiptSwapCount(hash, receipt) {
  if (!isHexString(hash, 32) || !isHexString(receipt?.transactionHash, 32) || receipt.transactionHash.toLowerCase() !== hash.toLowerCase() ||
      receipt.status !== '0x1' || !isHexString(receipt.blockHash, 32) || !Array.isArray(receipt.logs) || !receipt.logs.length) return null;
  let count = 0;
  for (const log of receipt.logs) {
    if (!log || log.removed || !Array.isArray(log.topics) || !log.topics.every(t => isHexString(t, 32)) || !isHexString(log.address, 20) ||
        (log.blockHash != null && log.blockHash !== receipt.blockHash) ||
        (log.transactionHash != null && (!isHexString(log.transactionHash, 32) || log.transactionHash.toLowerCase() !== hash.toLowerCase()))) return null;
    if (swapTopics.has(log.topics[0]?.toLowerCase())) count++;
  }
  return count;
}

export function positionSwapCosts(receipts) {
  const complete = receipts.length > 0 && receipts.every(row => Number.isSafeInteger(row.swapCount) && row.swapCount >= 0);
  const count = complete ? receipts.reduce((n, row) => n + row.swapCount, 0) : null;
  return { status: !complete ? 'unverified' : count ? 'requires-fee-attribution' : 'no-swaps',
    swapCount: count, feeRaw: count === 0 ? '0' : null, receipts: receipts.map(row => row.hash),
    scope: 'V2, V3 and V4 swap events in the tracked position transactions' };
}
