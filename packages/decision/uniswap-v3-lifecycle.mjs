import { Interface, ZeroAddress, toBeHex, toQuantity } from 'ethers';
import { positionSwapCosts, receiptSwapCount } from './funded-gas.mjs';
import { valueInQuoteRaw } from './uniswap-math.mjs';

export const positionManager = new Interface([
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function positions(uint256 tokenId) view returns (uint96 nonce,address operator,address token0,address token1,uint24 fee,int24 tickLower,int24 tickUpper,uint128 liquidity,uint256 feeGrowth0,uint256 feeGrowth1,uint128 owed0,uint128 owed1)',
  'function multicall(bytes[] calls)',
  'function refundETH()',
  'function createAndInitializePoolIfNecessary(address token0,address token1,uint24 fee,uint160 sqrtPriceX96)',
  'function mint((address token0,address token1,uint24 fee,int24 tickLower,int24 tickUpper,uint256 amount0Desired,uint256 amount1Desired,uint256 amount0Min,uint256 amount1Min,address recipient,uint256 deadline) params)',
  'function increaseLiquidity((uint256 tokenId,uint256 amount0Desired,uint256 amount1Desired,uint256 amount0Min,uint256 amount1Min,uint256 deadline) params)',
  'function decreaseLiquidity((uint256 tokenId,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline) params)',
  'function collect((uint256 tokenId,address recipient,uint128 amount0Max,uint128 amount1Max)) payable returns (uint256,uint256)',
  'event IncreaseLiquidity(uint256 indexed tokenId,uint128 liquidity,uint256 amount0,uint256 amount1)',
  'event DecreaseLiquidity(uint256 indexed tokenId,uint128 liquidity,uint256 amount0,uint256 amount1)',
  'event Collect(uint256 indexed tokenId,address recipient,uint256 amount0,uint256 amount1)',
  'event Transfer(address indexed from,address indexed to,uint256 indexed tokenId)',
]);
export const poolInterface = new Interface([
  'function liquidity() view returns (uint128)',
  'function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16,uint16,uint16,uint8,bool)',
  'event Collect(address indexed owner,address recipient,int24 indexed tickLower,int24 indexed tickUpper,uint128 amount0,uint128 amount1)',
  'event Mint(address sender,address indexed owner,int24 indexed tickLower,int24 indexed tickUpper,uint128 amount,uint256 amount0,uint256 amount1)',
]);

// Pool Collect reports the amounts actually paid. The manager event can be
// larger by rounding dust. Match the pool action immediately before this NFT's
// manager event so another NFT in the same multicall cannot contribute.
async function collectedAmounts(readReceipt, entry, position, { manager, pool, owner }) {
  const receipt = await readReceipt(entry.transactionHash);
  if (receipt?.transactionHash !== entry.transactionHash || receipt.blockHash !== entry.blockHash || receipt.status !== '0x1') {
    throw new Error('Missing v3 collection receipt');
  }
  const index = receipt.logs.findIndex(log => log.logIndex === entry.logIndex && log.address.toLowerCase() === manager &&
    log.data === entry.data && log.topics.join() === entry.topics.join());
  const preceding = receipt.logs[index - 1];
  if (preceding?.address.toLowerCase() !== pool || preceding.topics[0] !== poolInterface.getEvent('Collect').topicHash) {
    throw new Error('v3 collection has no matching pool payout');
  }
  const actual = poolInterface.parseLog(preceding).args;
  const requested = positionManager.parseLog(entry).args;
  if (actual.owner.toLowerCase() !== manager || actual.recipient !== requested.recipient || actual.recipient.toLowerCase() !== owner ||
      actual.tickLower !== position.tickLower || actual.tickUpper !== position.tickUpper ||
      actual.amount0 > requested.amount0 || actual.amount1 > requested.amount1) throw new Error('v3 collection terms differ');
  return actual;
}

async function positionHistory(rpc, receipt, head, position, readReceipt, market) {
  const { manager, tokenId, mint } = market;
  const changes = ['IncreaseLiquidity', 'DecreaseLiquidity', 'Collect'].map(name => positionManager.getEvent(name).topicHash);
  const topics = [changes, toBeHex(tokenId, 32)];
  const opening = receipt.logs.filter(log => log.address.toLowerCase() === manager &&
    log.topics[0] === changes[0] && log.topics[1] === topics[1]);
  if (opening.length !== 1) throw new Error('Ambiguous v3 opening deposit');
  let deposits0 = 0n, deposits1 = 0n, removed0 = 0n, removed1 = 0n, paid0 = 0n, paid1 = 0n, liquidity = 0n;
  const transactions = new Map();
  let sawOpening = false;
  let lastBlock = -1n, lastIndex = -1n;
  const end = BigInt(head.number);
  for (let start = BigInt(receipt.blockNumber); start <= end; start += 5000n) {
    const stop = start + 4999n < end ? start + 4999n : end;
    if (market.requireContinuousCustody) {
      const transfers = await rpc('eth_getLogs', [{ address: manager, fromBlock: toQuantity(start), toBlock: toQuantity(stop),
        topics: [positionManager.getEvent('Transfer').topicHash, null, null, topics[1]] }]);
      const isOpening = start === BigInt(receipt.blockNumber);
      if (transfers.length !== (isOpening ? 1 : 0)) throw new Error('Cannot attribute a transferred NFT to one custodian');
      if (isOpening) {
        const log = transfers[0];
        const transfer = positionManager.parseLog(log).args;
        if (log.removed || log.address.toLowerCase() !== manager || log.transactionHash !== mint || log.blockHash !== receipt.blockHash ||
            transfer.from !== ZeroAddress || transfer.to.toLowerCase() !== market.owner || transfer.tokenId !== tokenId) {
          throw new Error('The opening NFT transfer differs from the recorded custodian');
        }
      }
    }
    const logs = await rpc('eth_getLogs', [{ address: manager, fromBlock: toQuantity(start), toBlock: toQuantity(stop), topics }]);
    for (const entry of logs) {
      const block = BigInt(entry.blockNumber), index = BigInt(entry.logIndex);
      if (entry.removed || block < start || block > stop || block < lastBlock || (block === lastBlock && index <= lastIndex) ||
          entry.address.toLowerCase() !== manager || entry.topics[1] !== topics[1]) throw new Error('Inconsistent v3 NFT history');
      lastBlock = block;
      lastIndex = index;
      if (transactions.has(entry.transactionHash) && transactions.get(entry.transactionHash) !== entry.blockHash) {
        throw new Error('v3 transaction logs span different blocks');
      }
      transactions.set(entry.transactionHash, entry.blockHash);
      const { name, args } = positionManager.parseLog(entry);
      if (!sawOpening) {
        if (name !== 'IncreaseLiquidity' || entry.transactionHash !== mint || entry.blockHash !== receipt.blockHash ||
            entry.logIndex !== opening[0].logIndex || entry.data !== opening[0].data) throw new Error('Missing v3 opening deposit');
        sawOpening = true;
      }
      if (name === 'IncreaseLiquidity') {
        deposits0 += args.amount0;
        deposits1 += args.amount1;
        liquidity += args.liquidity;
      } else if (name === 'DecreaseLiquidity') {
        removed0 += args.amount0;
        removed1 += args.amount1;
        liquidity -= args.liquidity;
      } else if (name === 'Collect') {
        const actual = await collectedAmounts(readReceipt, entry, position, market);
        paid0 += actual.amount0;
        paid1 += actual.amount1;
      } else throw new Error('Unexpected v3 NFT event');
    }
  }
  if (!sawOpening || liquidity !== position.liquidity) throw new Error('v3 flow history does not reconcile to NFT liquidity');
  return { deposits0, deposits1, removed0, removed1, paid0, paid1, transactions };
}

function attributableCall(data, hash, position, { mint, owner, token0, token1, tokenId, fee }) {
  const action = positionManager.parseTransaction({ data });
  if (!action) return false;
  const params = action.args.length ? action.args[0] : null;
  switch (action.name) {
    case 'createAndInitializePoolIfNecessary':
      return hash === mint && action.args.token0.toLowerCase() === token0 && action.args.token1.toLowerCase() === token1 && action.args.fee === fee;
    case 'mint':
      return hash === mint && params.recipient.toLowerCase() === owner && params.token0.toLowerCase() === token0 &&
        params.token1.toLowerCase() === token1 && params.fee === fee && params.tickLower === position.tickLower && params.tickUpper === position.tickUpper;
    case 'increaseLiquidity':
    case 'decreaseLiquidity':
    case 'collect':
      return params.tokenId === tokenId;
    case 'refundETH':
      return true;
    default:
      return false;
  }
}

async function positionGas(transactions, readReceipt, rpc, position, value, market) {
  const { owner, manager, tokenId } = market;
  const receipts = [];
  let total = 0n;
  for (const [hash, blockHash] of transactions) {
    const [r, tx] = await Promise.all([readReceipt(hash), rpc('eth_getTransactionByHash', [hash])]);
    if (tx?.hash !== hash || tx.blockHash !== blockHash || tx.from?.toLowerCase() !== owner || tx.to?.toLowerCase() !== manager) {
      throw new Error('Position gas requires the matching owner transaction');
    }
    const action = positionManager.parseTransaction({ data: tx.input });
    const calls = action?.name === 'multicall' ? action.args.calls : [tx.input];
    if (!calls.length || !calls.every(data => attributableCall(data, hash, position, market))) {
      throw new Error('The v3 transaction contains calls outside this position');
    }
    if (r?.transactionHash !== hash || r.blockHash !== blockHash || r.status !== '0x1' ||
        r.from?.toLowerCase() !== owner || r.to?.toLowerCase() !== manager) {
      throw new Error('Position gas requires a matching receipt from the owner to the manager');
    }
    // A multicall can pay for several NFTs. Never assign its whole fee to one.
    for (const log of r.logs.filter(log => log.address.toLowerCase() === manager)) {
      const event = positionManager.parseLog(log);
      if (!event || event.args.tokenId !== tokenId) throw new Error('The v3 receipt includes unrelated manager activity');
    }
    const used = BigInt(r.gasUsed), price = BigInt(r.effectiveGasPrice);
    if (used <= 0n || price < 0n) throw new Error('Invalid v3 gas receipt');
    const wei = used * price;
    total += wei;
    receipts.push({ hash, blockHash, swapCount: receiptSwapCount(hash, r), gasUsed: String(used), effectiveGasPrice: String(price), feeWei: String(wei) });
  }
  return { wei: String(total), quoteRaw: String(value(0n, total)), receipts, swaps: positionSwapCosts(receipts),
    basis: 'Owner-paid position-manager transaction fees, including pool setup in the mint transaction. ETH is marked as WETH at the observation block.' };
}

export async function valueV3Lifecycle({ rpc, head, receipt, position, amount0, amount1, sqrtPrice, market }) {
  const { owner, manager, tokenId, mint } = market;
  const value = (quoteRaw, baseRaw) => valueInQuoteRaw({ quoteRaw, baseRaw, sqrtPriceX96: sqrtPrice });
  const valuation = { quote: market.quoteLabel, decimals: 6, principalRaw: String(value(amount0, amount1)),
    valueRaw: null, holdRaw: null, differenceRaw: null, lifetimeFeesRaw: null, status: 'unavailable' };
  const max = (1n << 128n) - 1n;
  const receipts = new Map([[mint, Promise.resolve(receipt)]]);
  const readReceipt = hash => {
    if (!receipts.has(hash)) receipts.set(hash, rpc('eth_getTransactionReceipt', [hash]));
    return receipts.get(hash);
  };
  try {
    const result = await rpc('eth_call', [{ from: owner, to: manager,
      data: positionManager.encodeFunctionData('collect', [[tokenId, owner, max, max]]) }, head.number]);
    const [owed0, owed1] = positionManager.decodeFunctionResult('collect', result);
    valuation.claimable = { amount0: String(owed0), amount1: String(owed1) };
    valuation.valueRaw = String(value(amount0 + owed0, amount1 + owed1));
    valuation.status = 'current-value';
    const h = await positionHistory(rpc, receipt, head, position, readReceipt, market);
    const fees0 = h.paid0 + owed0 - h.removed0, fees1 = h.paid1 + owed1 - h.removed1;
    if (fees0 < 0n || fees1 < 0n) throw new Error('v3 fees do not reconcile with withdrawn principal');
    const gross = value(amount0 + owed0 + h.paid0, amount1 + owed1 + h.paid1);
    const hold = value(h.deposits0, h.deposits1);
    Object.assign(valuation, { status: 'reconciled',
      flows: { deposited: [String(h.deposits0), String(h.deposits1)], removedPrincipal: [String(h.removed0), String(h.removed1)],
        collected: [String(h.paid0), String(h.paid1)] },
      sqrtPriceX96: String(sqrtPrice), transactions: Array.from(h.transactions, ([hash, blockHash]) => ({ hash, blockHash })), holdRaw: String(hold), grossWithDistributionsRaw: String(gross),
      differenceRaw: String(gross - hold), lifetimeFeesRaw: String(value(fees0, fees1)),
      lifetimeFees: { amount0: String(fees0), amount1: String(fees1) },
      basis: 'All deposited and distributed tokens valued at the same v3 pool price, before external costs.' });
    try {
      valuation.positionGas = await positionGas(h.transactions, readReceipt, rpc, position, value, market);
      valuation.afterPositionGasRaw = String(gross - hold - BigInt(valuation.positionGas.quoteRaw));
    } catch (error) {
      valuation.positionGas = { status: 'unavailable', reason: error.message };
      valuation.afterPositionGasRaw = null;
    }
  } catch (error) {
    valuation.reason = error.message;
  }
  return valuation;
}
