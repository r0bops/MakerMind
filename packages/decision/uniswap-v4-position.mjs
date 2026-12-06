import { AbiCoder, Interface, ZeroAddress, getAddress, keccak256, toQuantity } from 'ethers';
import permit2AllowanceAbi from './abi/permit2-allowance.json' with { type: 'json' };
import { sdkLiquidityCalldata, sdkMintCalldata } from './uniswap-sdk.mjs';

export const robinhoodPool = Object.freeze({
  chainId: 46630n,
  manager: '0x58daec3116aae6d93017baaea7749052e8a04fa7',
  poolManager: '0x8366a39cc670b4001a1121b8f6a443a643e40951',
  permit2: '0x000000000022d473030f116ddee9f6b43ac78ba3',
  key: Object.freeze(['0x7e955252e15c84f5768b83c41a71f9eba181802f', '0xc9f9c86933092bbbfff3ccb4b105a4a94bf3bd4e', 3000, 60, ZeroAddress]),
  decimals: Object.freeze([6, 18]), // USDG, TSLA
  id: '0x38f88da1f16ec1ddafcb2be5b3a0ee82ea9944da87a009e9b5e6fbfb94ba384b',
});

const abi = AbiCoder.defaultAbiCoder();
const poolKey = '(address,address,uint24,int24,address)';
const position = new Interface([
  'function poolManager() view returns (address)', 'function permit2() view returns (address)',
  'function modifyLiquidities(bytes unlockData,uint256 deadline) payable',
  'function ownerOf(uint256 tokenId) view returns (address)', 'function getPositionLiquidity(uint256 tokenId) view returns (uint128)',
  'function getPoolAndPositionInfo(uint256 tokenId) view returns ((address,address,uint24,int24,address),uint256)',
  'event Transfer(address indexed from,address indexed to,uint256 indexed tokenId)',
]);
const pool = new Interface(['function extsload(bytes32 slot) view returns (bytes32)',
  'event ModifyLiquidity(bytes32 indexed id,address indexed sender,int24 tickLower,int24 tickUpper,int256 liquidityDelta,bytes32 salt)']);
const token = new Interface(['function approve(address spender,uint256 amount) returns (bool)',
  'function balanceOf(address owner) view returns (uint256)', 'function allowance(address owner,address spender) view returns (uint256)',
  'event Transfer(address indexed from,address indexed to,uint256 value)']);
const permit = new Interface(permit2AllowanceAbi);
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const comparable = (address) => getAddress(address).toLowerCase();
const UINT128_MAX = 2n ** 128n - 1n;

export async function robinhoodTestnetRpc(method, params) {
  const endpoint = process.env.MAKERMIND_RHC_RPC_URL ?? 'https://rpc.testnet.chain.robinhood.com';
  const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`Robinhood testnet RPC returned HTTP ${response.status}`);
  const result = await response.json();
  if (result.error || result.result === undefined) throw new Error(`${method}: ${result.error?.message ?? 'missing result'}`);
  return result.result;
}

async function call(rpc, address, iface, method, args = [], block = 'latest') {
  const value = await rpc('eth_call', [{ to: address, data: iface.encodeFunctionData(method, args) }, block]);
  return iface.decodeFunctionResult(method, value);
}

function decodeEvents(receipt, address, iface, name) {
  const { topicHash } = iface.getEvent(name);
  return receipt.logs.filter((item) => item.address.toLowerCase() === address && item.topics[0] === topicHash)
    .map((item) => iface.parseLog(item).args);
}

export async function readRobinhoodNftCustody(tokenId, rpc = robinhoodTestnetRpc) {
  const [network, head] = await Promise.all([rpc('eth_chainId', []), rpc('eth_getBlockByNumber', ['latest', false])]);
  assert(BigInt(network) === robinhoodPool.chainId && head?.number && head.timestamp && /^0x[0-9a-f]{64}$/i.test(head.hash),
    'A pinned Robinhood testnet block is required');
  const [[owner], [liquidity]] = await Promise.all(['ownerOf', 'getPositionLiquidity'].map(method =>
    call(rpc, robinhoodPool.manager, position, method, [tokenId], head.number)));
  const pinned = await rpc('eth_getBlockByNumber', [head.number, false]);
  assert(pinned?.hash === head.hash, 'Robinhood position block changed');
  return { id: String(tokenId), network: 'eip155:46630', chainId: Number(robinhoodPool.chainId), owner: comparable(owner),
    liquidity: String(liquidity), open: liquidity > 0n, block: String(BigInt(head.number)), blockHash: head.hash,
    observedAt: new Date(Number(BigInt(head.timestamp)) * 1000).toISOString(), source: 'robinhood-testnet-rpc' };
}

export function decodeSlot0(word) {
  const packed = BigInt(word);
  return {
    sqrtPriceX96: BigInt.asUintN(160, packed),
    tick: Number(BigInt.asIntN(24, packed >> 160n)),
    protocolFee: Number((packed >> 184n) & 0xffffffn),
    lpFee: Number((packed >> 208n) & 0xffffffn),
  };
}

export async function inspectUniswapPool(rpc, block = 'latest') {
  const { chainId, manager, poolManager, permit2, id } = robinhoodPool;
  const stateSlot = keccak256(abi.encode(['bytes32', 'uint256'], [id, 6]));
  const [actualChain, [actualManager], [actualPermit], [slot0]] = await Promise.all([
    rpc('eth_chainId', []), call(rpc, manager, position, 'poolManager', [], block), call(rpc, manager, position, 'permit2', [], block),
    call(rpc, poolManager, pool, 'extsload', [stateSlot], block),
  ]);
  assert(BigInt(actualChain) === chainId && comparable(actualManager) === poolManager && comparable(actualPermit) === permit2,
    'The RPC does not match the verified Uniswap deployment');
  const { tick, sqrtPriceX96 } = decodeSlot0(slot0);
  assert(sqrtPriceX96 !== 0n, 'The configured pool is uninitialized');
  return { tick, sqrtPriceX96 };
}

export function prepareUniswapMint({ owner, tickLower, tickUpper, liquidity, caps, deadline }) {
  const account = comparable(owner);
  const spacing = robinhoodPool.key[3];
  const spend = caps.map(BigInt);
  const size = BigInt(liquidity);
  assert(BigInt(account) > 2n && Number.isSafeInteger(tickLower) && Number.isSafeInteger(tickUpper) && tickLower < tickUpper &&
    tickLower >= -887272 && tickUpper <= 887272 && tickLower % spacing === 0 && tickUpper % spacing === 0 &&
    size > 0n && size <= UINT128_MAX && spend.length === 2 && spend.every((amount) => amount > 0n && amount <= UINT128_MAX) &&
    Number.isSafeInteger(deadline) && deadline > 0 && deadline < 2 ** 48, 'Invalid Uniswap mint terms');
  // The mint-and-settle call is built by the Uniswap v4 SDK's position planner.
  const data = sdkMintCalldata({ chainId: robinhoodPool.chainId, key: robinhoodPool.key, decimals: robinhoodPool.decimals,
    owner: account, tickLower, tickUpper, liquidity: size, caps: spend, deadline });
  const approvals = currenciesForSpend(spend, deadline).flatMap(asset => asset.approvals);
  return { approvals, mint: { to: robinhoodPool.manager, data, value: '0x0' } };
}

// ERC-20 and Permit2 onchain allowance calls are distinct from a signed Permit2 permit.
function currenciesForSpend(caps, deadline) {
  return robinhoodPool.key.slice(0, 2).map((address, i) => {
    const cap = BigInt(caps[i]);
    const approvals = [
      { to: address, data: token.encodeFunctionData('approve', [robinhoodPool.permit2, cap]) },
      { to: robinhoodPool.permit2, data: permit.encodeFunctionData('approve', [address, robinhoodPool.manager, cap, deadline]) },
    ];
    return { address, cap, approvals };
  });
}

async function readSpend(rpc, owner, caps, deadline, block) {
  const { permit2, manager } = robinhoodPool;
  return Promise.all(currenciesForSpend(caps, deadline).map(async ({ address, cap, approvals: [erc20, permitApproval] }) => {
    const [[balance], [allowance], [permitted, expiration]] = await Promise.all([
      call(rpc, address, token, 'balanceOf', [owner], block), call(rpc, address, token, 'allowance', [owner, permit2], block),
      call(rpc, permit2, permit, 'allowance', [owner, address, manager], block),
    ]);
    const approvals = [];
    if (allowance < cap) approvals.push(erc20);
    if (cap > 0n && (permitted < cap || expiration < BigInt(deadline))) approvals.push(permitApproval);
    return { address, cap, balance, missing: balance >= cap ? 0n : cap - balance, approvals };
  }));
}

export async function preflightUniswapMint(rpc, terms) {
  const prepared = prepareUniswapMint(terms);
  const owner = comparable(terms.owner);
  const block = await rpc('eth_getBlockByNumber', ['latest', false]);
  assert(block?.number && block.hash && block.timestamp, 'Robinhood testnet did not return a complete head block');
  const { chainId } = robinhoodPool;
  const state = block.number;
  const [network, gasBalance, assets] = await Promise.all([
    inspectUniswapPool(rpc, state), rpc('eth_getBalance', [owner, state]).then(BigInt),
    readSpend(rpc, owner, terms.caps, terms.deadline, state),
  ]);
  const approvals = assets.flatMap((asset) => asset.approvals);
  const blockers = [];
  if (BigInt(block.timestamp) >= BigInt(terms.deadline)) blockers.push('MINT_DEADLINE_EXPIRED');
  if (gasBalance === 0n) blockers.push('NO_TEST_ETH');
  if (assets.some(({ missing }) => missing > 0n)) blockers.push('INSUFFICIENT_TOKEN_BALANCE');
  let gasEstimate = null;
  if (!blockers.length) {
    const nextTransactions = approvals.length ? approvals : [prepared.mint];
    const [gasPrice, units] = await Promise.all([rpc('eth_gasPrice', []).then(BigInt),
      Promise.all(nextTransactions.map((transaction) => rpc('eth_estimateGas', [{ from: owner, ...transaction }]).then(BigInt)))]);
    const total = units.reduce((sum, gas) => sum + gas, 0n);
    gasEstimate = { stage: approvals.length ? 'approvals' : 'mint', units: total, gasPrice, estimatedWei: total * gasPrice };
    if (gasBalance < gasEstimate.estimatedWei) blockers.push('INSUFFICIENT_TEST_ETH');
  }
  if (approvals.length) blockers.push('PERMIT2_APPROVALS_PENDING');
  return { owner, chainId, block: state, blockHash: block.hash, tick: network.tick, gasBalance,
    assets: assets.map(({ approvals: _, ...asset }) => asset), blockers, gasEstimate, approvals, mint: prepared.mint };
}

// Prepare an owner-originated call for an existing NFT. The owner signs the returned
// calldata after reviewing the pinned pool, limits and deadline. This function only reads.
export async function preflightUniswapLiquidity(rpc, terms, blockTag = 'latest') {
  const { action, deadline } = terms;
  const owner = comparable(terms.owner);
  assert(BigInt(owner) > 2n && (!('recipient' in terms) || comparable(terms.recipient) === owner), 'Recipient must be the NFT owner');
  assert(['increase', 'decrease', 'collect'].includes(action), 'Unsupported liquidity action');
  assert(Number.isSafeInteger(deadline) && deadline > 0 && deadline < 2 ** 48, 'Invalid deadline');
  const uint = (value, max) => {
    assert((typeof value === 'bigint' || typeof value === 'string' || Number.isSafeInteger(value)) &&
      /^\d+$/.test(String(value)) && BigInt(value) <= max, 'Invalid unsigned integer');
    return BigInt(value);
  };
  const tokenId = uint(terms.tokenId, (1n << 256n) - 1n);
  const liquidity = uint(terms.liquidity, UINT128_MAX);
  assert(Array.isArray(terms.limits) && terms.limits.length === 2, 'Supply two raw token limits in pool order');
  const limits = terms.limits.map(value => uint(value, UINT128_MAX));
  if (action === 'collect') assert(liquidity === 0n && limits.every(v => v === 0n), 'Fee collection requires zero liquidity and limits');
  else assert(liquidity > 0n && limits.some(v => v > 0n), 'Liquidity and at least one token limit must be positive');

  const head = await rpc('eth_getBlockByNumber', [blockTag, false]);
  assert(head?.number && head.hash && BigInt(head.timestamp) < BigInt(deadline), 'Action deadline expired or block unavailable');
  const { manager, chainId, key, decimals } = robinhoodPool;
  const [[actualOwner], [currentLiquidity], [actualKey]] = await Promise.all([
    call(rpc, manager, position, 'ownerOf', [tokenId], head.number),
    call(rpc, manager, position, 'getPositionLiquidity', [tokenId], head.number),
    call(rpc, manager, position, 'getPoolAndPositionInfo', [tokenId], head.number),
    inspectUniswapPool(rpc, head.number),
  ]);
  assert(comparable(actualOwner) === owner, 'NFT owner mismatch');
  assert(keccak256(abi.encode([poolKey], [actualKey])) === robinhoodPool.id, 'NFT pool mismatch');
  if (action === 'decrease') assert(liquidity <= currentLiquidity, 'Decrease exceeds position liquidity');
  const assets = action === 'increase' ? await readSpend(rpc, owner, limits, deadline, head.number) : [];
  const approvals = assets.flatMap(asset => asset.approvals);
  const blockers = [];
  if (assets.some(asset => asset.missing > 0n)) blockers.push('INSUFFICIENT_TOKEN_BALANCE');
  if (approvals.length) blockers.push('PERMIT2_APPROVALS_PENDING');
  const data = sdkLiquidityCalldata({ chainId, key, decimals, action, tokenId, liquidity, limits, owner, deadline });
  const transaction = { from: owner, to: manager, data, value: '0x0' };
  if (!blockers.length) await rpc('eth_call', [transaction, head.number]);
  const canonical = await rpc('eth_getBlockByNumber', [head.number, false]);
  assert(canonical?.hash === head.hash, 'The canonical block changed during preflight');
  return { chainId, block: head.number, blockHash: head.hash, poolId: robinhoodPool.id, tokenId, owner, action,
    currentLiquidity, liquidity, limits, deadline, approvals, blockers, simulated: !blockers.length, transaction };
}

export async function reconcileUniswapMint(rpc, terms, hash, { localFork = false } = {}) {
  const manifest = prepareUniswapMint(terms);
  const expectedOwner = comparable(terms.owner);
  const { manager, poolManager, key, id } = robinhoodPool;
  const [receipt, tx] = await Promise.all([rpc('eth_getTransactionReceipt', [hash]), rpc('eth_getTransactionByHash', [hash])]);
  const targetHash = hash.toLowerCase();
  assert(receipt?.status === '0x1' && receipt.transactionHash?.toLowerCase() === targetHash &&
    tx?.hash?.toLowerCase() === targetHash && tx.blockHash === receipt.blockHash && tx.blockNumber === receipt.blockNumber && comparable(tx.to) === manager &&
    comparable(tx.from) === expectedOwner && tx.input === manifest.mint.data && BigInt(tx.value) === 0n,
  'Receipt does not match the prepared mint');
  const [network, canonicalBlock, boundary] = await Promise.all([
    inspectUniswapPool(rpc, receipt.blockNumber), rpc('eth_getBlockByNumber', [receipt.blockNumber, false]),
    localFork ? null : rpc('eth_getBlockByNumber', ['finalized', false]),
  ]);
  assert(canonicalBlock?.hash === receipt.blockHash, 'Destination receipt differs from the canonical block');
  assert(network.sqrtPriceX96 && (localFork || (boundary?.number && BigInt(boundary.number) >= BigInt(receipt.blockNumber))),
    'Destination receipt is not finalized');
  const minted = decodeEvents(receipt, manager, position, 'Transfer');
  const modified = decodeEvents(receipt, poolManager, pool, 'ModifyLiquidity');
  assert(minted.length === 1 && minted[0].from === ZeroAddress && comparable(minted[0].to) === expectedOwner && modified.length === 1,
    'Expected one minted NFT and one pool change');
  const tokenId = minted[0].tokenId;
  const change = modified[0];
  assert(change.id === id && comparable(change.sender) === manager && Number(change.tickLower) === terms.tickLower &&
    Number(change.tickUpper) === terms.tickUpper && change.liquidityDelta === BigInt(terms.liquidity) && BigInt(change.salt) === tokenId,
  'Pool change differs from the prepared mint');

  const block = receipt.blockNumber;
  const previousBlock = toQuantity(BigInt(block) - 1n);
  const [[owner], [liquidity], [actualKey, packed], balances] = await Promise.all([
    call(rpc, manager, position, 'ownerOf', [tokenId], block), call(rpc, manager, position, 'getPositionLiquidity', [tokenId], block),
    call(rpc, manager, position, 'getPoolAndPositionInfo', [tokenId], block), Promise.all(key.slice(0, 2).map(async (address, index) => {
      const transfers = decodeEvents(receipt, address, token, 'Transfer');
      const spent = transfers.filter((transfer) => comparable(transfer.from) === expectedOwner && comparable(transfer.to) === poolManager)
        .reduce((sum, transfer) => sum + transfer.value, 0n);
      const [[before], [after]] = await Promise.all([call(rpc, address, token, 'balanceOf', [expectedOwner], previousBlock),
        call(rpc, address, token, 'balanceOf', [expectedOwner], block)]);
      assert(spent <= BigInt(terms.caps[index]) && spent === before - after, 'Uniswap transfer does not reconcile to wallet balance or cap');
      return { token: address, before, after, spent };
    })),
  ]);
  assert(comparable(owner) === expectedOwner && liquidity === BigInt(terms.liquidity) && keccak256(abi.encode([poolKey], [actualKey])) === id &&
    Number(BigInt.asIntN(24, packed >> 8n)) === terms.tickLower && Number(BigInt.asIntN(24, packed >> 32n)) === terms.tickUpper,
  'Settled NFT owner, position bounds, or liquidity differs');
  return { execution: localFork ? 'local-fork' : 'public-testnet', chainId: robinhoodPool.chainId, hash, block, blockHash: receipt.blockHash,
    tokenId, owner, liquidity, tickLower: terms.tickLower, tickUpper: terms.tickUpper, balances };
}
