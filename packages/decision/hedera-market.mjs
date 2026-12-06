// Verified Hedera testnet market for the live decision path.
//
// The original candidate WHBAR/USDC pool (0.0.9283328) is rejected: at the
// recorded block it priced WHBAR near 1.78 USDC while Kraken quoted about
// 0.0426 USD/HBAR. The MakerMind demo instead uses the isolated
// mmrUSDC/mmrUSD pool that was seeded from the recorded Kraken USDC/USD path.
// The mock stables are mapped to USDC/USD as a labelled benchmark; this is not a
// claim that the test tokens are real USDC.
import { Interface, toQuantity } from 'ethers';
import { validatePriceMark } from './price-mark.mjs';
import { formatPrice, priceForSqrt } from './pool-price.mjs';
import { sha256 } from './trail.mjs';

export const HEDERA_NETWORK = 'hedera:testnet';
export const HEDERA_CHAIN_ID = 296;
export const PRICE_DECIMALS = 8;
export const PRICE_SCALE = 10n ** BigInt(PRICE_DECIMALS);
const BPS = 10_000n;
const ACCOUNT = /^0\.0\.\d+$/;
const ADDRESS = /^0x[\da-f]{40}$/i;

export const VERIFIED_MARKET = Object.freeze({
  schemaVersion: 1,
  id: 'hedera-testnet-mmr-stable-v1',
  label: 'MakerMind mock USDC/USD benchmark market',
  network: HEDERA_NETWORK,
  chainId: HEDERA_CHAIN_ID,
  base: { id: '0.0.11721057', symbol: 'mmrUSDC', decimals: 6 },
  quote: { id: '0.0.11721058', symbol: 'mmrUSD', decimals: 6 },
  baseIsToken0: true,
  venue: {
    name: 'SaucerSwap V2',
    factory: '0.0.1197038',
    factoryAddress: '0x00000000000000000000000000000000001243ee',
    router: '0.0.1414040',
    routerAddress: '0x0000000000000000000000000000000000159398',
    positionManager: '0.0.1308184',
    positionManagerAddress: '0x000000000000000000000000000000000013f618',
    positionNft: '0.0.1310436',
    positionNftAddress: '0x000000000000000000000000000000000013fee4',
    pool: '0.0.11721059',
    poolAddress: '0xe2dB1910D1e276c7A0213Af9920e3d1fa5F94458',
    fee: 3000,
    tickSpacing: 60,
  },
  vault: {
    id: '0.0.11721194',
    owner: '0.0.11720073',
    executor: '0.0.11719995',
    ownerAddress: '0x8eed9b6fbe43e34a683fb467ffbb7e6f82dbc4cb',
    executorAddress: '0x101fd4c684bc79cd8d132643db00ccb9aadd1ef2',
  },
  trader: { account: '0.0.11721056', wallet: '0xb91096fb0bd1ebcc9c11290cbad317956e38e889' },
  reference: {
    source: 'kraken:USDCUSD',
    kind: 'benchmark',
    url: 'https://api.kraken.com/0/public/Trades?pair=USDCUSD&count=1',
    mapping: 'mmrUSDC and mmrUSD are test stables mapped at par to USDC/USD. The reference is a labelled benchmark for the mock pair.',
  },
  quoteSizeBaseUnits: '500000',
  // Network gas, not the vault's payable SaucerSwap fee. The 0.5 token trader
  // quote at the current 2.6M gas limit fits well inside ten HBAR.
  maxHbarFeeTinybars: '1000000000',
  policy: {
    maxReferenceAgeSeconds: 120,
    maxQuoteAgeSeconds: 120,
    maxDecisionBlockAgeSeconds: 120,
    maxDivergenceBps: 300,
    maxQuoteImpactBps: 80,
    minPoolLiquidity: '100000000',
    minSigningWindowSeconds: 15,
  },
});

export const REJECTED_WHBAR_POOL = Object.freeze({
  id: '0.0.9283328',
  address: '0x914b98992d7ed602d1f5d9084ece8160fc0e741a',
  pair: 'USDC/WHBAR',
  fee: 3000,
  reason: 'The 0.30% WHBAR/USDC testnet pool priced WHBAR near 1.78 USDC while the Kraken HBAR/USD reference was near 0.0426 USD/HBAR.',
});

const POOL_ABI = new Interface([
  'function slot0() view returns(uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function liquidity() view returns(uint128)',
  'function token0() view returns(address)',
  'function token1() view returns(address)',
  'function fee() view returns(uint24)',
  'function factory() view returns(address)',
  'function tickSpacing() view returns(int24)',
]);
const FACTORY_ABI = new Interface(['function getPool(address,address,uint24) view returns(address)']);
const VAULT_ABI = new Interface([
  'function owner() view returns(address)',
  'function executor() view returns(address)',
  'function token0() view returns(address)',
  'function token1() view returns(address)',
  'function positionNft() view returns(address)',
  'function positionManager() view returns(address)',
  'function withdrawOnly() view returns(bool)',
  'function heartbeatDeadline() view returns(uint256)',
  'function reductionNonce() view returns(uint256)',
  'function mandate() view returns(bool autoReduce,bool autoRangeChange,uint16 maxReductionBps,int24 tickFloor,int24 tickCeiling,uint256 maxHbarFee,uint32 maxActionsPerDay,uint64 expiry)',
]);
const MANAGER_ABI = new Interface([
  'function positions(uint256) view returns(address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)',
]);
const NFT_ABI = new Interface(['function ownerOf(uint256) view returns(address)']);
const ROUTER_ABI = new Interface([
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)',
]);
const TOKEN_ABI = new Interface(['function decimals() view returns(uint8)', 'function symbol() view returns(string)']);

export const hederaAddress = (id) => {
  if (!ACCOUNT.test(id ?? '')) throw new Error('A Hedera account or contract ID is required');
  return `0x${BigInt(id.split('.')[2]).toString(16).padStart(40, '0')}`;
};
const low = (value) => typeof value === 'string' ? value.toLowerCase() : value;
const sameAddress = (left, right) => typeof left === 'string' && typeof right === 'string' && low(left) === low(right);
const gateError = (code, message) => {
  const error = new Error(`${code}: ${message}`);
  error.code = code;
  return error;
};

export function isExecutableReferenceKind(kind) {
  return kind === 'direct' || kind === 'provider-feed';
}

export function validateMarketConfig(config = VERIFIED_MARKET) {
  const fail = (code, message) => { throw gateError(code, message); };
  if (!config || typeof config !== 'object') fail('INVALID_MARKET', 'A verified market configuration is required');
  if (config.network !== HEDERA_NETWORK || Number(config.chainId) !== HEDERA_CHAIN_ID) {
    fail('NETWORK_MISMATCH', 'The verified market must be Hedera testnet (296)');
  }
  if (typeof config.id !== 'string' || !config.id) fail('INVALID_MARKET', 'A stable market ID is required');
  for (const [side, asset] of Object.entries({ base: config.base, quote: config.quote })) {
    if (!asset || !ACCOUNT.test(asset.id ?? '') || typeof asset.symbol !== 'string' || !asset.symbol ||
        !Number.isSafeInteger(asset.decimals) || asset.decimals < 0 || asset.decimals > 18) {
      fail('TOKEN_MISMATCH', `The ${side} asset identity or decimals are invalid`);
    }
  }
  if (config.base.id === config.quote.id) fail('TOKEN_MISMATCH', 'The base and quote assets must differ');
  if (typeof config.baseIsToken0 !== 'boolean') fail('TOKEN_MISMATCH', 'The pool token orientation is required');
  for (const [key, id] of Object.entries({
    factory: config.venue?.factory, router: config.venue?.router, positionManager: config.venue?.positionManager,
    positionNft: config.venue?.positionNft, pool: config.venue?.pool,
  })) {
    if (!ACCOUNT.test(id ?? '')) fail('VENUE_MISMATCH', `The venue ${key} ID is invalid`);
  }
  for (const [key, address] of Object.entries({
    pool: config.venue?.poolAddress, factory: config.venue?.factoryAddress, router: config.venue?.routerAddress,
    positionManager: config.venue?.positionManagerAddress, positionNft: config.venue?.positionNftAddress,
  })) {
    if (!ADDRESS.test(address ?? '')) fail('VENUE_MISMATCH', `The venue ${key} EVM address is invalid`);
  }
  if (![100, 500, 1500, 3000, 10000].includes(Number(config.venue?.fee))) {
    fail('POOL_MISMATCH', 'The pool fee tier is not a supported SaucerSwap V2 tier');
  }
  if (!Number.isSafeInteger(config.venue?.tickSpacing) || config.venue.tickSpacing <= 0) {
    fail('POOL_MISMATCH', 'The pool tick spacing is invalid');
  }
  for (const [key, id] of Object.entries({ vault: config.vault?.id, owner: config.vault?.owner, executor: config.vault?.executor, trader: config.trader?.account })) {
    if (!ACCOUNT.test(id ?? '')) fail('VAULT_MISMATCH', `The ${key} account ID is invalid`);
  }
  if (!ADDRESS.test(config.trader?.wallet ?? '') || !ADDRESS.test(config.vault?.ownerAddress ?? '') ||
      !ADDRESS.test(config.vault?.executorAddress ?? '')) fail('VAULT_MISMATCH', 'A trader or vault EVM address is invalid');
  if (typeof config.reference?.source !== 'string' || !config.reference.source ||
      typeof config.reference?.kind !== 'string' || !config.reference.kind ||
      typeof config.reference?.mapping !== 'string' || !config.reference.mapping) {
    fail('REFERENCE_MISMATCH', 'A reference source, kind and mapping are required');
  }
  const ref = config.reference;
  if (ref.kind !== 'benchmark' && !isExecutableReferenceKind(ref.kind)) {
    fail('REFERENCE_MISMATCH', 'Unknown market reference kind');
  }
  if (ref.kind !== 'benchmark' && ref.source === VERIFIED_MARKET.reference.source &&
      [config.base.id, config.quote.id].some(id => id === VERIFIED_MARKET.base.id || id === VERIFIED_MARKET.quote.id)) {
    fail('REFERENCE_MISMATCH', 'The Kraken USDC/USD feed is a mapped benchmark for the mock tokens');
  }
  if (!/^\d+$/.test(config.quoteSizeBaseUnits ?? '') || BigInt(config.quoteSizeBaseUnits) <= 0n) {
    fail('QUOTE_MISMATCH', 'A positive quote size is required');
  }
  if (!/^\d+$/.test(config.maxHbarFeeTinybars ?? '') || BigInt(config.maxHbarFeeTinybars) <= 0n) {
    fail('FEE_LIMIT', 'A positive HBAR fee budget is required');
  }
  const policy = config.policy ?? {};
  for (const key of ['maxReferenceAgeSeconds', 'maxQuoteAgeSeconds', 'maxDecisionBlockAgeSeconds',
    'maxDivergenceBps', 'maxQuoteImpactBps', 'minSigningWindowSeconds']) {
    if (!Number.isSafeInteger(policy[key]) || policy[key] < 0) fail('INVALID_POLICY', `The ${key} policy is invalid`);
  }
  if (!/^\d+$/.test(policy.minPoolLiquidity ?? '') || BigInt(policy.minPoolLiquidity) <= 0n) {
    fail('INVALID_POLICY', 'A positive minimum pool liquidity is required');
  }
  return config;
}

export function marketDigest(config = VERIFIED_MARKET) {
  validateMarketConfig(config);
  return sha256({
    id: config.id, network: config.network, chainId: config.chainId,
    base: config.base, quote: config.quote, baseIsToken0: config.baseIsToken0,
    venue: config.venue, vault: config.vault, trader: config.trader,
    reference: config.reference, quoteSizeBaseUnits: config.quoteSizeBaseUnits,
    maxHbarFeeTinybars: config.maxHbarFeeTinybars, policy: config.policy,
  });
}

export async function resolveMarketConfig({ config = VERIFIED_MARKET, readCall, query, block = 'latest' } = {}) {
  validateMarketConfig(config);
  if (typeof readCall !== 'function' || typeof query !== 'function') throw new Error('Market resolution requires readCall and query functions');
  const checks = [];
  const pass = (code) => { checks.push(code); return true; };
  const readBlock = typeof block === 'object' && block?.number != null ? toQuantity(BigInt(block.number)) : block;
  const [factory, router, manager, nft, pool, vault] = await Promise.all([
    query(`contracts/${config.venue.factory}`), query(`contracts/${config.venue.router}`),
    query(`contracts/${config.venue.positionManager}`), query(`tokens/${config.venue.positionNft}`),
    query(`contracts/${config.venue.pool}`), query(`contracts/${config.vault.id}`),
  ]);
  const mirrors = [
    ['factory', factory, config.venue.factory, config.venue.factoryAddress],
    ['router', router, config.venue.router, config.venue.routerAddress],
    ['position manager', manager, config.venue.positionManager, config.venue.positionManagerAddress],
    ['pool', pool, config.venue.pool, config.venue.poolAddress],
    ['vault', vault, config.vault.id, null],
  ];
  for (const [label, record, id, address] of mirrors) {
    if (!record || record.deleted || record.contract_id !== id || (address && !sameAddress(record.evm_address, address))) {
      throw gateError('VENUE_MISMATCH', `The verified ${label} record does not match ${id}`);
    }
  }
  if (!nft || nft.deleted || nft.token_id !== config.venue.positionNft) {
    throw gateError('VENUE_MISMATCH', `The verified position NFT record does not match ${config.venue.positionNft}`);
  }
  pass('VENUE_RECORDS');

  const [baseToken, quoteToken, owner, executor] = await Promise.all([
    query(`tokens/${config.base.id}`), query(`tokens/${config.quote.id}`),
    query(`accounts/${config.vault.owner}`), query(`accounts/${config.vault.executor}`),
  ]);
  for (const [label, token, asset] of [['base', baseToken, config.base], ['quote', quoteToken, config.quote]]) {
    if (!token || token.deleted || token.token_id !== asset.id || String(token.decimals) !== String(asset.decimals) ||
        token.symbol !== asset.symbol) {
      throw gateError('TOKEN_MISMATCH', `The ${label} token record does not match ${asset.id} ${asset.symbol}/${asset.decimals}`);
    }
  }
  if (!owner || owner.deleted || owner.account !== config.vault.owner || !sameAddress(owner.evm_address, config.vault.ownerAddress) ||
      !executor || executor.deleted || executor.account !== config.vault.executor ||
      !sameAddress(executor.evm_address, config.vault.executorAddress)) {
    throw gateError('VAULT_MISMATCH', 'The verified owner or restricted executor account is unavailable');
  }
  pass('TOKEN_RECORDS');

  const poolAddress = config.venue.poolAddress;
  const vaultAddress = hederaAddress(config.vault.id);
  const token0 = hederaAddress(config.base.id);
  const token1 = hederaAddress(config.quote.id);
  const [poolToken0, poolToken1, poolFee, poolSpacing, factoryPool, slot0, liquidity,
    vaultOwner, vaultExecutor, vaultToken0, vaultToken1, positionNft, positionManager, withdrawOnly, heartbeatDeadline,
    mandate, nonce] = await Promise.all([
    readCall(poolAddress, POOL_ABI, 'token0', [], {}, readBlock),
    readCall(poolAddress, POOL_ABI, 'token1', [], {}, readBlock),
    readCall(poolAddress, POOL_ABI, 'fee', [], {}, readBlock),
    readCall(poolAddress, POOL_ABI, 'tickSpacing', [], {}, readBlock),
    readCall(config.venue.factoryAddress, FACTORY_ABI, 'getPool', [token0, token1, config.venue.fee], {}, readBlock),
    readCall(poolAddress, POOL_ABI, 'slot0', [], {}, readBlock),
    readCall(poolAddress, POOL_ABI, 'liquidity', [], {}, readBlock),
    readCall(vaultAddress, VAULT_ABI, 'owner', [], {}, readBlock),
    readCall(vaultAddress, VAULT_ABI, 'executor', [], {}, readBlock),
    readCall(vaultAddress, VAULT_ABI, 'token0', [], {}, readBlock),
    readCall(vaultAddress, VAULT_ABI, 'token1', [], {}, readBlock),
    readCall(vaultAddress, VAULT_ABI, 'positionNft', [], {}, readBlock),
    readCall(vaultAddress, VAULT_ABI, 'positionManager', [], {}, readBlock),
    readCall(vaultAddress, VAULT_ABI, 'withdrawOnly', [], {}, readBlock),
    readCall(vaultAddress, VAULT_ABI, 'heartbeatDeadline', [], {}, readBlock),
    readCall(vaultAddress, VAULT_ABI, 'mandate', [], {}, readBlock).then((value) => ({ value }))
      .catch((error) => {
        if (!/execution reverted|contract_revert|revert/i.test(error.message)) throw error;
        return { error: error.message };
      }),
    readCall(vaultAddress, VAULT_ABI, 'reductionNonce', [], {}, readBlock),
  ]);
  const expected0 = config.baseIsToken0 ? token0 : token1;
  const expected1 = config.baseIsToken0 ? token1 : token0;
  if (!sameAddress(poolToken0[0], expected0) || !sameAddress(poolToken1[0], expected1) ||
      Number(poolFee[0]) !== config.venue.fee || Number(poolSpacing[0]) !== config.venue.tickSpacing) {
    throw gateError('POOL_MISMATCH', 'The live pool tokens, fee or tick spacing do not match the verified market');
  }
  if (!sameAddress(factoryPool[0], poolAddress)) {
    throw gateError('POOL_MISMATCH', 'The SaucerSwap factory does not resolve the verified pool');
  }
  if (!sameAddress(vaultToken0[0], expected0) || !sameAddress(vaultToken1[0], expected1) ||
      !sameAddress(positionNft[0], config.venue.positionNftAddress) ||
      !sameAddress(positionManager[0], config.venue.positionManagerAddress)) {
    throw gateError('VAULT_MISMATCH', 'The vault assets, NFT collection or position manager do not match the verified market');
  }
  const ownerMatches = sameAddress(vaultOwner[0], config.vault.ownerAddress);
  const executorMatches = sameAddress(vaultExecutor[0], config.vault.executorAddress);
  if (!ownerMatches || !executorMatches) {
    throw gateError('VAULT_MISMATCH', 'The live vault owner or restricted executor does not match the verified configuration');
  }
  pass('POOL_AND_VAULT');

  return {
    status: 'resolved',
    marketId: config.id,
    marketDigest: marketDigest(config),
    block: normalizeBlock(block),
    checks,
    pool: {
      id: config.venue.pool, address: poolAddress, token0: poolToken0[0], token1: poolToken1[0],
      fee: Number(poolFee[0]), tickSpacing: Number(poolSpacing[0]),
      sqrtPriceX96: slot0[0].toString(), tick: Number(slot0[1]), liquidity: liquidity[0].toString(),
      price: formatPrice(priceForSqrt(slot0[0], config.baseIsToken0)),
      priceBaseUnits: priceForSqrt(slot0[0], config.baseIsToken0).toString(),
    },
    vault: {
      id: config.vault.id, address: vaultAddress, owner: vaultOwner[0], executor: vaultExecutor[0],
      ownerVerified: true, executorVerified: true,
      withdrawOnly: Boolean(withdrawOnly[0]), heartbeatDeadline: heartbeatDeadline[0].toString(),
      token0: vaultToken0[0], token1: vaultToken1[0],
      positionNft: positionNft[0], positionManager: positionManager[0],
      reductionNonce: nonce[0].toString(),
      mandateStatus: mandate.value ? 'available' : 'unavailable',
      mandateError: mandate.error ?? null,
      authorization: mandate.value ? 'standing-mandate-and-owner-approval' : 'owner-explicit-approval',
      mandate: mandate.value ? {
        active: Boolean(mandate.value[0]) && Number(mandate.value[7]) > 0,
        autoReduce: Boolean(mandate.value[0]), autoRangeChange: Boolean(mandate.value[1]),
        maxReductionBps: Number(mandate.value[2]), tickFloor: Number(mandate.value[3]), tickCeiling: Number(mandate.value[4]),
        maxHbarFee: mandate.value[5].toString(), maxActionsPerDay: Number(mandate.value[6]),
        expiry: Number(mandate.value[7]),
      } : null,
    },
  };
}

export async function readCustody({ config = VERIFIED_MARKET, serial, readCall, query, block = 'latest' } = {}) {
  validateMarketConfig(config);
  if (!/^\d+$/.test(String(serial)) || BigInt(serial) <= 0n) throw gateError('CUSTODY_MISMATCH', 'A funded position serial is required');
  if (typeof readCall !== 'function') throw new Error('Custody verification requires readCall');
  const vaultAddress = hederaAddress(config.vault.id);
  const nftAddress = config.venue.positionNftAddress;
  const managerAddress = config.venue.positionManagerAddress;
  const readBlock = typeof block === 'object' && block?.number != null ? toQuantity(BigInt(block.number)) : block;
  const [holder, position] = await Promise.all([
    readCall(nftAddress, NFT_ABI, 'ownerOf', [BigInt(serial)], {}, readBlock),
    readCall(managerAddress, MANAGER_ABI, 'positions', [BigInt(serial)], {}, readBlock),
  ]);
  const [token0, token1, fee, lower, upper, liquidity] = position;
  const expected0 = config.baseIsToken0 ? hederaAddress(config.base.id) : hederaAddress(config.quote.id);
  const expected1 = config.baseIsToken0 ? hederaAddress(config.quote.id) : hederaAddress(config.base.id);
  if (!sameAddress(holder[0], vaultAddress)) throw gateError('CUSTODY_MISMATCH', 'The funded NFT is not held by the verified vault');
  if (!sameAddress(token0, expected0) || !sameAddress(token1, expected1) || Number(fee) !== config.venue.fee || liquidity <= 0n) {
    throw gateError('CUSTODY_MISMATCH', 'The funded NFT does not match the verified pool or has no liquidity');
  }
  if (Number(lower) >= Number(upper)) throw gateError('CUSTODY_MISMATCH', 'The funded position has invalid tick bounds');
  let nftRecord = null;
  if (typeof query === 'function') {
    nftRecord = await query(`tokens/${config.venue.positionNft}/nfts/${serial}`);
    if (nftRecord && (nftRecord.account_id !== config.vault.id || nftRecord.deleted)) {
      throw gateError('CUSTODY_MISMATCH', 'The Mirror Node NFT record does not show vault custody');
    }
  }
  const asOf = typeof block === 'object' && block?.number != null ? {
    number: String(BigInt(block.number)),
    block: String(BigInt(block.number)),
    timestamp: block.timestamp != null ? String(BigInt(block.timestamp)) : null,
    at: block.timestamp != null ? new Date(Number(block.timestamp) * 1000).toISOString() : null,
  } : null;
  return {
    serial: String(serial), holder: holder[0], vault: vaultAddress,
    token0, token1, fee: Number(fee), lower: Number(lower), upper: Number(upper),
    liquidity: liquidity.toString(), nftRecord, asOf,
  };
}

export function expectedQuoteOutput({ sizeBaseUnits, priceBaseUnits, baseDecimals, quoteDecimals }) {
  const size = BigInt(sizeBaseUnits);
  const price = BigInt(priceBaseUnits);
  const numerator = size * price * 10n ** BigInt(quoteDecimals);
  const denominator = PRICE_SCALE * 10n ** BigInt(baseDecimals);
  return numerator / denominator;
}

export function quotePriceBaseUnits({ amountIn, amountOut, baseDecimals, quoteDecimals }) {
  if (BigInt(amountIn) <= 0n || BigInt(amountOut) <= 0n) throw gateError('QUOTE_MISMATCH', 'The quote must contain positive amounts');
  return (BigInt(amountOut) * PRICE_SCALE * 10n ** BigInt(baseDecimals)) /
    (BigInt(amountIn) * 10n ** BigInt(quoteDecimals));
}

export function qualifyHederaMarket({
  config = VERIFIED_MARKET, resolved, custody, quote, reference, decisionAt, now = decisionAt, policy = config.policy,
} = {}) {
  validateMarketConfig(config);
  const checks = [];
  const blockers = [];
  const executionBlockers = [];
  const add = (code, detail = null) => { blockers.push({ code, detail }); };
  const addExecution = (code, detail = null) => { executionBlockers.push({ code, detail }); };
  const pass = (code) => checks.push(code);
  const decisionTime = Number(decisionAt);
  if (!Number.isSafeInteger(decisionTime) || decisionTime <= 0) add('INVALID_DECISION_TIME', 'A unix decision time is required');
  if (!resolved || resolved.status !== 'resolved' || resolved.marketId !== config.id) {
    add('MARKET_UNRESOLVED', 'The live market identity was not resolved');
  }
  if (!custody || custody.serial == null) add('CUSTODY_MISMATCH', 'A funded vault position is required');
  if (!quote || quote.amountOut == null) add('QUOTE_MISMATCH', 'A size-specific executable quote is required');
  if (!reference || reference.priceBaseUnits == null) add('REFERENCE_MISMATCH', 'An independent reference observation is required');
  else if (reference.source !== config.reference.source || reference.kind !== config.reference.kind) {
    add('REFERENCE_MISMATCH', 'The reference source and kind must match the verified market configuration');
  }
  if (reference?.priceBaseUnits != null && reference.observationKind !== 'provider-timestamp') {
    add('REFERENCE_TIMESTAMP', 'The independent reference needs the provider observation time, not the HTTP fetch time');
  }

  if (!blockers.length) {
    const pool = resolved.pool;
    const vault = resolved.vault;
    if (pool.id !== config.venue.pool || !sameAddress(pool.address, config.venue.poolAddress) ||
        Number(pool.fee) !== config.venue.fee) add('POOL_MISMATCH', 'The resolved pool is not the verified pool');
    if (custody.serial !== String(custody.serial) || BigInt(custody.serial) <= 0n ||
        BigInt(custody.liquidity ?? 0) <= 0n) add('CUSTODY_MISMATCH', 'The vault position has no remaining liquidity');
    if (!sameAddress(custody.holder, custody.vault ?? hederaAddress(config.vault.id)) ||
        !sameAddress(custody.token0, pool.token0) || !sameAddress(custody.token1, pool.token1) ||
        Number(custody.fee) !== config.venue.fee) add('CUSTODY_MISMATCH', 'The funded position does not match the vault and pool');
    if (BigInt(pool.liquidity) < BigInt(config.policy.minPoolLiquidity)) {
      add('POOL_DEPTH', `The pool has ${pool.liquidity} liquidity, below the ${config.policy.minPoolLiquidity} minimum`);
    }
    if (String(quote.sizeBaseUnits ?? quote.amountIn ?? quote.size) !== config.quoteSizeBaseUnits) {
      add('QUOTE_SIZE', 'The executable quote is for a different size');
    }
    if (!sameAddress(quote.tokenIn, hederaAddress(config.base.id)) || !sameAddress(quote.tokenOut, hederaAddress(config.quote.id)) ||
        Number(quote.fee) !== config.venue.fee) add('QUOTE_MISMATCH', 'The quote route does not match the verified pair');
    if (!sameAddress(quote.recipient, config.trader.wallet)) add('QUOTE_RECIPIENT', 'The quote recipient is not the configured trader');
    if (quote.block != null && resolved.block?.number != null && String(BigInt(quote.block)) !== String(BigInt(resolved.block.number))) {
      add('BLOCK_MISMATCH', 'The executable quote was not read at the resolved market block');
    }
    if (Number(quote.deadline) <= decisionTime + config.policy.minSigningWindowSeconds) {
      add('QUOTE_EXPIRED', 'The executable quote deadline is inside the signing window');
    }
    if (BigInt(quote.amountOut) <= 0n || BigInt(quote.minimumOut ?? 0) <= 0n ||
        BigInt(quote.minimumOut ?? 0) > BigInt(quote.amountOut)) add('QUOTE_MISMATCH', 'The quote output or minimum is invalid');
    const spotOut = expectedQuoteOutput({
      sizeBaseUnits: config.quoteSizeBaseUnits, priceBaseUnits: pool.priceBaseUnits,
      baseDecimals: config.base.decimals, quoteDecimals: config.quote.decimals,
    });
    if (spotOut <= 0n) add('POOL_MISMATCH', 'The pool price cannot be converted to a quote');
    else {
      const impact = (spotOut - BigInt(quote.amountOut)) * BPS / spotOut;
      if (impact > BigInt(config.policy.maxQuoteImpactBps)) {
        add('QUOTE_IMPACT', `The quote impact is ${impact} bps, above the ${config.policy.maxQuoteImpactBps} bps limit`);
      }
    }
  }

  // The price mark is the executable quote, normalized to quote per base. The
  // independent reference must be fresh and within the owner policy.
  let priceGate = null;
  if (!blockers.length) {
    const mark = {
      source: 'saucerswap-v2-quote', decimals: PRICE_DECIMALS, observedAt: Number(quote.observedAt ?? decisionTime),
      snapshot: quote.snapshot ?? `hedera:${quote.block}:${config.quoteSizeBaseUnits}`,
      priceBaseUnits: quote.priceBaseUnits ?? quotePriceBaseUnits({
        amountIn: config.quoteSizeBaseUnits, amountOut: quote.amountOut,
        baseDecimals: config.base.decimals, quoteDecimals: config.quote.decimals,
      }).toString(),
    };
    priceGate = validatePriceMark({
      mark,
      reference: { ...reference, decimals: PRICE_DECIMALS },
      decisionAt: decisionTime,
      policy: { source: mark.source, decimals: PRICE_DECIMALS,
        maxAgeSeconds: policy.maxReferenceAgeSeconds, maxDivergenceBps: policy.maxDivergenceBps },
    });
    if (!priceGate.valid) {
      add(priceGate.reason ?? 'REFERENCE_INVALID',
        `The executable quote did not satisfy the reference gate: ${priceGate.reason}`);
    } else {
      pass('REFERENCE_GATE');
    }
    if (quote.observedAt != null && decisionTime - Number(quote.observedAt) > policy.maxQuoteAgeSeconds) {
      add('QUOTE_AGE', 'The executable quote is older than the policy allows');
    }
    if (resolved.block?.timestamp != null && decisionTime - Number(resolved.block.timestamp) > policy.maxDecisionBlockAgeSeconds) {
      add('MARKET_BLOCK_AGE', 'The resolved market block is older than the policy allows');
    }
    if (resolved.block?.timestamp != null && Number(resolved.block.timestamp) - decisionTime > 15) {
      add('MARKET_BLOCK_FUTURE', 'The resolved market block is in the future');
    }
  }

  const vault = resolved?.vault;
  if (config.reference.kind === 'benchmark') {
    addExecution('REFERENCE_READ_ONLY', 'A mapped benchmark supports read-only decisions. Execution needs a reference for the exact market assets.');
  }
  if (!vault || vault.ownerVerified !== true || vault.executorVerified !== true) {
    addExecution('VAULT_MISMATCH', 'The live vault owner or restricted executor is not verified');
  }
  if (config.vault.owner === config.vault.executor) {
    addExecution('SIGNER_ROLE_COLLISION', 'The owner and restricted executor must be separate accounts');
  }
  if (config.trader.account === config.vault.owner || config.trader.account === config.vault.executor) {
    addExecution('TRADER_ROLE_COLLISION', 'The browser trader must be separate from the LP owner and executor');
  }
  if (vault?.withdrawOnly) addExecution('HEARTBEAT_INACTIVE', 'The vault is withdraw-only until the owner re-arms the heartbeat');
  if (!vault?.mandate?.active || vault?.mandate?.autoReduce !== true || Number(vault?.mandate?.expiry) <= decisionTime ||
      Number(vault?.mandate?.maxReductionBps) <= 0) {
    if (vault?.mandateStatus === 'available') {
      addExecution('MANDATE_INACTIVE', 'The owner must install an active reduction mandate before the restricted executor can submit');
    } else {
      checks.push('EXPLICIT_OWNER_APPROVAL');
    }
  }
  const feeBudget = BigInt(config.maxHbarFeeTinybars);
  if (quote?.maxHbarFeeTinybars != null && BigInt(quote.maxHbarFeeTinybars) > feeBudget) {
    addExecution('FEE_LIMIT', 'The quoted HBAR fee exceeds the demo budget');
  }

  const eligible = blockers.length === 0;
  const executionReady = eligible && executionBlockers.length === 0;
  const digest = sha256({
    market: marketDigest(config), block: resolved?.block ?? null, pool: resolved?.pool ?? null,
    vault: vault ?? null, custody, quote, reference, decisionAt, policy, blockers, executionBlockers,
  });
  return {
    status: eligible ? 'QUALIFIED' : 'HOLD',
    eligible,
    executionReady,
    verdict: eligible ? 'QUALIFIED' : 'HOLD',
    reason: eligible ? null : blockers[0].code,
    executionReason: executionReady ? null : executionBlockers[0]?.code ?? null,
    blockers,
    executionBlockers,
    checks,
    marketId: config.id,
    marketDigest: marketDigest(config),
    snapshot: digest,
    decisionAt,
    block: resolved?.block ?? null,
    pool: resolved?.pool ?? null,
    vault: vault ?? null,
    owner: config.vault.owner,
    executor: config.vault.executor,
    custody: custody ?? null,
    quote: quote ?? null,
    reference: reference ?? null,
    policy,
  };
}

function normalizeBlock(block) {
  if (block == null) return null;
  if (typeof block === 'object') {
    return {
      number: block.number != null ? String(BigInt(block.number)) : null,
      hash: block.hash ?? null,
      timestamp: block.timestamp != null ? String(BigInt(block.timestamp)) : null,
    };
  }
  if (typeof block === 'string' && !/^(0x[\da-f]+|\d+)$/i.test(block)) return { number: null, hash: null, timestamp: null };
  return { number: String(BigInt(block)), hash: null, timestamp: null };
}
