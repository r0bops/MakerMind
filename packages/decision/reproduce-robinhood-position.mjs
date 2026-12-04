// Reproduce the funded Robinhood Chain position from public receipts and contract state.
//
//   node packages/decision/reproduce-robinhood-position.mjs
//   MAKERMIND_RHC_RPC_URL=https://robinhood-testnet.drpc.org \
//     node packages/decision/reproduce-robinhood-position.mjs [block-number]
//
// The opening read needs historical state. If the configured RPC cannot serve block
// 161016101, the receipt reconciliation still runs and the script reports the missing
// historical input instead of inventing amounts.
import { Interface, getAddress, toQuantity } from 'ethers';
import {
  ROBINHOOD_OPENING, ROBINHOOD_POSITION, formatRaw, readRobinhoodPosition,
} from './robinhood-position.mjs';
import { robinhoodPool, robinhoodTestnetRpc } from './uniswap-v4-position.mjs';

const TRANSFER = new Interface(['event Transfer(address indexed from,address indexed to,uint256 value)']);
const transferTopic = TRANSFER.getEvent('Transfer').topicHash;
const same = (left, right) => getAddress(left).toLowerCase() === getAddress(right).toLowerCase();
const sum = (values) => values.reduce((total, value) => total + value, 0n);

async function reconcileMint() {
  const [receipt, transaction, block] = await Promise.all([
    robinhoodTestnetRpc('eth_getTransactionReceipt', [ROBINHOOD_OPENING.hash]),
    robinhoodTestnetRpc('eth_getTransactionByHash', [ROBINHOOD_OPENING.hash]),
    robinhoodTestnetRpc('eth_getBlockByNumber', [toQuantity(ROBINHOOD_OPENING.block), false]),
  ]);
  if (!receipt || receipt.status !== '0x1') throw new Error('The mint receipt is missing or reverted');
  if (receipt.blockNumber !== toQuantity(ROBINHOOD_OPENING.block)) throw new Error('The mint is not in the pinned opening block');
  if (block?.hash !== ROBINHOOD_OPENING.blockHash || receipt.blockHash !== ROBINHOOD_OPENING.blockHash) {
    throw new Error('The opening block hash does not match the verified mint');
  }
  if (!same(transaction.from, ROBINHOOD_POSITION.owner)) throw new Error('The mint sender is not the verified owner');
  if (!same(transaction.to, robinhoodPool.manager)) throw new Error('The mint destination is not the PositionManager');

  const spends = new Map([[robinhoodPool.key[0].toLowerCase(), 0n], [robinhoodPool.key[1].toLowerCase(), 0n]]);
  for (const log of receipt.logs) {
    if (log.topics[0] !== transferTopic || log.data === '0x') continue;
    const token = log.address.toLowerCase();
    if (!spends.has(token)) continue;
    const { from, to, value } = TRANSFER.parseLog(log).args;
    if (same(from, ROBINHOOD_POSITION.owner) && same(to, robinhoodPool.poolManager)) spends.set(token, spends.get(token) + value);
  }
  const usdgRaw = spends.get(robinhoodPool.key[0].toLowerCase());
  const tslaRaw = spends.get(robinhoodPool.key[1].toLowerCase());
  if (usdgRaw !== ROBINHOOD_OPENING.usdgRaw || tslaRaw !== ROBINHOOD_OPENING.tslaRaw) {
    throw new Error(`Receipt spend ${usdgRaw}/${tslaRaw} differs from the pinned deposit`);
  }

  const nft = receipt.logs.find((log) => same(log.address, robinhoodPool.manager) && log.topics[0] === transferTopic &&
    BigInt(log.topics[1]) === 0n && same(`0x${log.topics[2].slice(-40)}`, ROBINHOOD_POSITION.owner) &&
    BigInt(log.topics[3]) === ROBINHOOD_OPENING.tokenId);
  if (!nft) throw new Error('The receipt does not mint the verified NFT to the owner');

  return {
    status: 'reconciled',
    transaction: ROBINHOOD_OPENING.hash,
    block: String(ROBINHOOD_OPENING.block),
    blockHash: ROBINHOOD_OPENING.blockHash,
    blockTimestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
    owner: ROBINHOOD_POSITION.owner,
    tokenId: String(ROBINHOOD_OPENING.tokenId),
    spent: {
      usdg: { raw: String(usdgRaw), formatted: formatRaw(usdgRaw, 6) },
      tsla: { raw: String(tslaRaw), formatted: formatRaw(tslaRaw, 18) },
    },
    explorer: ROBINHOOD_POSITION.evidence.transaction,
    hcs: ROBINHOOD_POSITION.evidence.hcs,
  };
}

async function openingState() {
  try {
    return await readRobinhoodPosition({ blockTag: toQuantity(ROBINHOOD_OPENING.block) });
  } catch (error) {
    return { status: 'unavailable', error: String(error.message ?? error) };
  }
}

const verification = await reconcileMint();
const opening = await openingState();
const snapshot = await readRobinhoodPosition({ blockTag: process.argv[2] ?? 'latest' });
const openingCheck = opening.status === 'live' ? {
  status: 'reproduced',
  amounts: opening.amounts,
  matchesPinnedDeposit: opening.amounts.usdg.raw === String(ROBINHOOD_OPENING.usdgRaw) &&
    opening.amounts.tsla.raw === String(ROBINHOOD_OPENING.tslaRaw),
  poolPrice: opening.pair.price,
  fees: opening.fees,
  valuation: opening.valuation,
} : opening;

console.log(JSON.stringify({
  network: ROBINHOOD_POSITION.network,
  pair: snapshot.pair,
  nft: snapshot.tokenId,
  manager: snapshot.manager,
  poolId: snapshot.poolId,
  verification,
  opening: { block: String(ROBINHOOD_OPENING.block), check: openingCheck },
  snapshot: {
    status: snapshot.status,
    asOf: snapshot.asOf,
    readAt: snapshot.readAt,
    rangeStatus: snapshot.position?.rangeStatus,
    amounts: snapshot.amounts,
    fees: snapshot.fees,
    valuation: snapshot.valuation,
    costs: snapshot.costs,
    net: snapshot.net,
    custody: snapshot.custody,
    evidence: snapshot.evidence,
    notes: snapshot.notes,
    error: snapshot.error,
  },
}, (_, value) => typeof value === 'bigint' ? value.toString() : value, 2));
