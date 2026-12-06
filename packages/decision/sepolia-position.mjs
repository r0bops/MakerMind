import { Interface, ZeroAddress, toBeHex, toQuantity } from 'ethers';
import { positionSwapCosts, receiptSwapCount } from './funded-gas.mjs';
import { formatRaw, valueInQuoteRaw } from './uniswap-math.mjs';

import { sdkV3Position } from './uniswap-sdk.mjs';

const network = { name: 'Ethereum Sepolia', chainId: '11155111' };
const manager = '0x1238536071e1c677a632429e3655c799b22cda52';
const pool = '0x12c9dd87e0194edd8d54547e0447e4bc38e87f9e';
const owner = '0x9e15a220cc2cfcfa3381c5488434291eb65eaa78';
const tokenId = 235356n;
const fee = 500n;
const testUsdc = '0x768f42455a2d082e23ceef7d51e5787c82d67a39';
const weth = '0xfff9976782d46cc05630d1f6ebab18b2324d6b14';
const mint = '0xd8dbadfba33566fc0fe5170ec0c8421b30a1665070922c00cecd13b0c51db457';
const evidence = {
  mint: `https://sepolia.etherscan.io/tx/${mint}`,
  nft: `https://app.uniswap.org/positions/v3/ethereum_sepolia/${tokenId}`,
  pool: `https://app.uniswap.org/explore/pools/ethereum_sepolia/${pool}`,
};

const positionManager = new Interface([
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
const poolInterface = new Interface([
  'function liquidity() view returns (uint128)',
  'function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16,uint16,uint16,uint8,bool)',
  'event Collect(address indexed owner,address recipient,int24 indexed tickLower,int24 indexed tickUpper,uint128 amount0,uint128 amount1)',
  'event Mint(address sender,address indexed owner,int24 indexed tickLower,int24 indexed tickUpper,uint128 amount,uint256 amount0,uint256 amount1)',
]);

async function sepoliaRpc(method, params) {
  const endpoint = process.env.MAKERMIND_SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
  const response = await fetch(endpoint, {
    method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(5_000),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!response.ok) throw new Error(`Sepolia RPC returned HTTP ${response.status}.`);
  const result = await response.json();
  if (result.error || result.result === undefined) throw new Error(`Sepolia RPC could not read ${method}.`);
  return result.result;
}

async function call(rpc, address, iface, method, args, block) {
  const result = await rpc('eth_call', [{ to: address, data: iface.encodeFunctionData(method, args) }, block]);
  return iface.decodeFunctionResult(method, result);
}

// Pool Collect reports the amounts actually paid. The manager event can be
// larger by rounding dust. Match the pool action immediately before this NFT's
// manager event so another NFT in the same multicall cannot contribute.
async function collectedAmounts(readReceipt, entry, position) {
  const receipt = await readReceipt(entry.transactionHash);
  if (receipt?.transactionHash !== entry.transactionHash || receipt.blockHash !== entry.blockHash || receipt.status !== '0x1') {
    throw new Error('Missing Sepolia collection receipt');
  }
  const index = receipt.logs.findIndex(log => log.logIndex === entry.logIndex && log.address.toLowerCase() === manager &&
    log.data === entry.data && log.topics.join() === entry.topics.join());
  const preceding = receipt.logs[index - 1];
  if (preceding?.address.toLowerCase() !== pool || preceding.topics[0] !== poolInterface.getEvent('Collect').topicHash) {
    throw new Error('Sepolia collection has no matching pool payout');
  }
  const actual = poolInterface.parseLog(preceding).args;
  const requested = positionManager.parseLog(entry).args;
  if (actual.owner.toLowerCase() !== manager || actual.recipient !== requested.recipient ||
      actual.tickLower !== position.tickLower || actual.tickUpper !== position.tickUpper ||
      actual.amount0 > requested.amount0 || actual.amount1 > requested.amount1) throw new Error('Sepolia collection terms differ');
  return actual;
}

async function positionHistory(rpc, receipt, head, position, readReceipt) {
  const changes = ['IncreaseLiquidity', 'DecreaseLiquidity', 'Collect'].map(name => positionManager.getEvent(name).topicHash);
  const topics = [changes, toBeHex(tokenId, 32)];
  const opening = receipt.logs.filter(log => log.address.toLowerCase() === manager &&
    log.topics[0] === changes[0] && log.topics[1] === topics[1]);
  if (opening.length !== 1) throw new Error('Ambiguous Sepolia opening deposit');
  let deposits0 = 0n, deposits1 = 0n, removed0 = 0n, removed1 = 0n, paid0 = 0n, paid1 = 0n, liquidity = 0n;
  const transactions = new Map();
  let sawOpening = false;
  let lastBlock = -1n, lastIndex = -1n;
  const end = BigInt(head.number);
  for (let start = BigInt(receipt.blockNumber); start <= end; start += 5000n) {
    const stop = start + 4999n < end ? start + 4999n : end;
    const logs = await rpc('eth_getLogs', [{ address: manager, fromBlock: toQuantity(start), toBlock: toQuantity(stop), topics }]);
    for (const entry of logs) {
      const block = BigInt(entry.blockNumber), index = BigInt(entry.logIndex);
      if (entry.removed || block < start || block > stop || block < lastBlock || (block === lastBlock && index <= lastIndex) ||
          entry.address.toLowerCase() !== manager || entry.topics[1] !== topics[1]) throw new Error('Inconsistent Sepolia NFT history');
      lastBlock = block;
      lastIndex = index;
      if (transactions.has(entry.transactionHash) && transactions.get(entry.transactionHash) !== entry.blockHash) {
        throw new Error('Sepolia transaction logs span different blocks');
      }
      transactions.set(entry.transactionHash, entry.blockHash);
      const { name, args } = positionManager.parseLog(entry);
      if (!sawOpening) {
        if (name !== 'IncreaseLiquidity' || entry.transactionHash !== mint || entry.blockHash !== receipt.blockHash ||
            entry.logIndex !== opening[0].logIndex || entry.data !== opening[0].data) throw new Error('Missing Sepolia opening deposit');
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
        const actual = await collectedAmounts(readReceipt, entry, position);
        paid0 += actual.amount0;
        paid1 += actual.amount1;
      } else throw new Error('Unexpected Sepolia NFT event');
    }
  }
  if (!sawOpening || liquidity !== position.liquidity) throw new Error('Sepolia flow history does not reconcile to NFT liquidity');
  return { deposits0, deposits1, removed0, removed1, paid0, paid1, transactions };
}

function attributableCall(data, hash, position) {
  const action = positionManager.parseTransaction({ data });
  if (!action) return false;
  const params = action.args.length ? action.args[0] : null;
  switch (action.name) {
    case 'createAndInitializePoolIfNecessary':
      return hash === mint && action.args.token0.toLowerCase() === testUsdc && action.args.token1.toLowerCase() === weth && action.args.fee === fee;
    case 'mint':
      return hash === mint && params.recipient.toLowerCase() === owner && params.token0.toLowerCase() === testUsdc &&
        params.token1.toLowerCase() === weth && params.fee === fee && params.tickLower === position.tickLower && params.tickUpper === position.tickUpper;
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

async function positionGas(transactions, readReceipt, rpc, position, value) {
  const receipts = [];
  let total = 0n;
  for (const [hash, blockHash] of transactions) {
    const [r, tx] = await Promise.all([readReceipt(hash), rpc('eth_getTransactionByHash', [hash])]);
    if (tx?.hash !== hash || tx.blockHash !== blockHash || tx.from?.toLowerCase() !== owner || tx.to?.toLowerCase() !== manager) {
      throw new Error('Position gas requires the matching owner transaction');
    }
    const action = positionManager.parseTransaction({ data: tx.input });
    const calls = action?.name === 'multicall' ? action.args.calls : [tx.input];
    if (!calls.length || !calls.every(data => attributableCall(data, hash, position))) {
      throw new Error('The Sepolia transaction contains calls outside this position');
    }
    if (r?.transactionHash !== hash || r.blockHash !== blockHash || r.status !== '0x1' ||
        r.from?.toLowerCase() !== owner || r.to?.toLowerCase() !== manager) {
      throw new Error('Position gas requires a matching receipt from the owner to the manager');
    }
    // A multicall can pay for several NFTs. Never assign its whole fee to one.
    for (const log of r.logs.filter(log => log.address.toLowerCase() === manager)) {
      const event = positionManager.parseLog(log);
      if (!event || event.args.tokenId !== tokenId) throw new Error('The Sepolia receipt includes unrelated manager activity');
    }
    const used = BigInt(r.gasUsed), price = BigInt(r.effectiveGasPrice);
    if (used <= 0n || price < 0n) throw new Error('Invalid Sepolia gas receipt');
    const wei = used * price;
    total += wei;
    receipts.push({ hash, blockHash, swapCount: receiptSwapCount(hash, r), gasUsed: String(used), effectiveGasPrice: String(price), feeWei: String(wei) });
  }
  return { wei: String(total), quoteRaw: String(value(0n, total)), receipts, swaps: positionSwapCosts(receipts),
    basis: 'Owner-paid position-manager transaction fees, including pool setup in the mint transaction. ETH is marked as WETH at the observation block.' };
}

export async function readSepoliaPosition({ rpc = sepoliaRpc } = {}) {
  const [chainId, head, finalized, receipt] = await Promise.all([
    rpc('eth_chainId', []),
    rpc('eth_getBlockByNumber', ['latest', false]),
    rpc('eth_getBlockByNumber', ['finalized', false]),
    rpc('eth_getTransactionReceipt', [mint]),
  ]);
  if (BigInt(chainId) !== BigInt(network.chainId)) throw new Error('The RPC must use Ethereum Sepolia.');
  if (receipt?.status !== '0x1' || receipt.transactionHash !== mint || !head?.hash) {
    throw new Error('The Sepolia mint receipt or head block is unavailable.');
  }
  const minted = receipt.logs.some((log) => {
    if (log.address.toLowerCase() !== manager || log.topics[0] !== positionManager.getEvent('Transfer').topicHash) return false;
    const transfer = positionManager.parseLog(log).args;
    return transfer.from === ZeroAddress && transfer.to.toLowerCase() === owner && transfer.tokenId === tokenId;
  });
  const supplied = receipt.logs.some((log) => log.address.toLowerCase() === pool && log.topics[0] === poolInterface.getEvent('Mint').topicHash
    && poolInterface.parseLog(log).args.owner.toLowerCase() === manager);
  if (!minted || !supplied) throw new Error('The receipt does not match the configured Sepolia NFT and pool.');

  const [mintBlock, [observedOwner], position, [sqrtPrice, tick], [poolLiquidity]] = await Promise.all([
    rpc('eth_getBlockByNumber', [receipt.blockNumber, false]),
    call(rpc, manager, positionManager, 'ownerOf', [tokenId], head.number),
    call(rpc, manager, positionManager, 'positions', [tokenId], head.number),
    call(rpc, pool, poolInterface, 'slot0', [], head.number),
    call(rpc, pool, poolInterface, 'liquidity', [], head.number),
  ]);
  if (mintBlock?.hash !== receipt.blockHash) throw new Error('The Sepolia mint block is no longer canonical.');
  const snapshot = {
    network, evidence, source: 'rpc', simulated: false,
    asOf: { block: BigInt(head.number).toString(), hash: head.hash, timestamp: new Date(Number(BigInt(head.timestamp)) * 1000).toISOString() },
    mint: { finalized: finalized?.number != null && BigInt(finalized.number) >= BigInt(receipt.blockNumber) },
  };
  if (observedOwner.toLowerCase() !== owner) {
    return { ...snapshot, status: 'owner-mismatch', reason: 'The Sepolia position changed owners.' };
  }
  if (position.token0.toLowerCase() !== testUsdc || position.token1.toLowerCase() !== weth || position.fee !== fee) {
    throw new Error('The Sepolia NFT no longer matches the configured pool.');
  }
  const { liquidity } = position;
  const { amount0, amount1, inRange } = sdkV3Position({ chainId, currencies: [[testUsdc, 6], [weth, 18]],
    fee, sqrtPrice, currentTick: Number(tick), poolLiquidity, liquidity, tickLower: Number(position.tickLower), tickUpper: Number(position.tickUpper) });
  const value = (quoteRaw, baseRaw) => valueInQuoteRaw({ quoteRaw, baseRaw, sqrtPriceX96: sqrtPrice });
  const valuation = { quote: 'Pool test USDC', decimals: 6, principalRaw: String(value(amount0, amount1)),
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
    const h = await positionHistory(rpc, receipt, head, position, readReceipt);
    const fees0 = h.paid0 + owed0 - h.removed0, fees1 = h.paid1 + owed1 - h.removed1;
    if (fees0 < 0n || fees1 < 0n) throw new Error('Sepolia fees do not reconcile with withdrawn principal');
    const gross = value(amount0 + owed0 + h.paid0, amount1 + owed1 + h.paid1);
    const hold = value(h.deposits0, h.deposits1);
    Object.assign(valuation, { status: 'reconciled', holdRaw: String(hold), grossWithDistributionsRaw: String(gross),
      differenceRaw: String(gross - hold), lifetimeFeesRaw: String(value(fees0, fees1)),
      lifetimeFees: { amount0: String(fees0), amount1: String(fees1) },
      basis: 'All deposited and distributed tokens valued at the same Sepolia pool price, before external costs.' });
    try {
      valuation.positionGas = await positionGas(h.transactions, readReceipt, rpc, position, value);
      valuation.afterPositionGasRaw = String(gross - hold - BigInt(valuation.positionGas.quoteRaw));
    } catch (error) {
      valuation.positionGas = { status: 'unavailable', reason: error.message };
      valuation.afterPositionGasRaw = null;
    }
  } catch (error) {
    valuation.reason = error.message;
  }
  const pinned = await rpc('eth_getBlockByNumber', [head.number, false]);
  if (pinned?.hash !== head.hash) throw new Error('The Sepolia observation block changed during valuation');
  return {
    ...snapshot, valuation, status: liquidity > 0n ? 'live' : 'empty',
    position: { tokenId: tokenId.toString(), feeTier: '0.05%', inRange, liquidity: liquidity.toString() },
    amounts: [
      { label: 'Pool test USDC', address: testUsdc, formatted: formatRaw(amount0, 6) },
      { label: 'WETH', address: weth, formatted: formatRaw(amount1, 18) },
    ],
  };
}

const cache = { snapshot: null, expires: 0, pending: null };

export async function readSepoliaPositionCached() {
  if (cache.snapshot && Date.now() < cache.expires) return cache.snapshot;
  cache.pending ??= readSepoliaPosition().then((snapshot) => {
    cache.snapshot = snapshot;
    cache.expires = Date.now() + 30_000;
    return snapshot;
  }).catch(() => {
    if (cache.snapshot?.status === 'live') {
      return { ...cache.snapshot, source: 'cache', status: 'cached', reason: 'Sepolia RPC refresh failed. Balances are from the block shown.' };
    }
    return { network, evidence, status: 'unavailable', reason: 'The Sepolia position could not be read.' };
  }).finally(() => { cache.pending = null; });
  return cache.pending;
}
