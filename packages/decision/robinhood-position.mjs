// The funded MakerMind position on Robinhood Chain testnet: Uniswap v4 NFT 1103185 in the
// USDG / TSLA pool. Everything here is a public read. The opening facts are pinned to the
// finalized mint, and each observation is pinned to one block so amounts, fees and values
// describe the same state.
import { historicalGasCost, positionSwapCosts, receiptSwapCount } from './funded-gas.mjs';
import { AbiCoder, Interface, getAddress, keccak256, solidityPacked, toBeHex } from 'ethers';
import { sdkPositionFees } from './uniswap-sdk.mjs';
import { decodeSlot0, robinhoodPool, robinhoodTestnetRpc } from './uniswap-v4-position.mjs';
import {
  basePerQuoteScaled, formatRaw, positionAmountsAt,
  quotePerBaseScaled, sqrtRatioAtTick, valueInQuoteRaw,
} from './uniswap-math.mjs';

export {
  Q96, Q128, Q192, PRICE_SCALE, UINT256, feeGrowthInside, formatRaw, positionAmountsAt, sqrtRatioAtTick, wrapUint256,
} from './uniswap-math.mjs';

const abi = AbiCoder.defaultAbiCoder();

export const ROBINHOOD_NETWORK = Object.freeze({
  name: 'Robinhood Chain testnet',
  chainId: 46630n,
  chainIdDecimal: 46630,
});

export const ROBINHOOD_OPENING = Object.freeze({
  block: 161016101n,
  blockHash: '0x1b2870520097f4b39f7cb0297bfbe03a3d8f169bcd1989a61c1815d2461605dc',
  hash: '0x11f1abd00e867df8a466d0bd165b7a3e4125ec3c49d21e492bbbff9b2f9f124a',
  tokenId: 1103185n,
  liquidity: 6550625171n,
  tickLower: 226740,
  tickUpper: 227940,
  usdgRaw: 2339n,
  tslaRaw: 15999999998131n,
});

// These are the transactions that set up and submitted the measured run. They are listed so
// gas can be attributed from public receipts without treating every later wallet action as a
// cost of this position.
export const ROBINHOOD_SETUP_TRANSACTIONS = Object.freeze([
  { hash: '0xd163f0c618d7f8eb064be7637d30317dab2e3944fe1b9421cd06d2e88d03581b', label: 'Approve USDG for Permit2' },
  { hash: '0xc4f20e5d3967721e0d96295734c095fa317f005ebd227e056134fc29237f863d', label: 'Permit2 approval for USDG' },
  { hash: '0xf8600c465e053623fddc89fbb75b99b1df5382faeac5ced5e9212d5c9dfefabb', label: 'Approve TSLA for Permit2' },
  { hash: '0x6b879b331e46da261d9e68efd7ad2d61cb4ec7be9a64e1f1ff40182b92ba75de', label: 'Permit2 approval for TSLA' },
  { hash: '0x11f1abd00e867df8a466d0bd165b7a3e4125ec3c49d21e492bbbff9b2f9f124a', label: 'Mint NFT 1103185' },
]);

export const ROBINHOOD_POSITION = Object.freeze({
  network: ROBINHOOD_NETWORK,
  owner: '0x8EEd9B6Fbe43E34a683FB467ffBb7e6f82dbC4cB',
  tokenId: ROBINHOOD_OPENING.tokenId,
  manager: robinhoodPool.manager,
  poolManager: robinhoodPool.poolManager,
  poolId: robinhoodPool.id,
  key: robinhoodPool.key,
  opening: ROBINHOOD_OPENING,
  setupTransactions: ROBINHOOD_SETUP_TRANSACTIONS,
  evidence: {
    transaction: `https://explorer.testnet.chain.robinhood.com/tx/${ROBINHOOD_OPENING.hash}`,
    block: `https://explorer.testnet.chain.robinhood.com/block/${ROBINHOOD_OPENING.block}`,
    nft: `https://explorer.testnet.chain.robinhood.com/token/${robinhoodPool.manager}/instance/${ROBINHOOD_OPENING.tokenId}`,
    hcs: 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/11',
    manager: `https://explorer.testnet.chain.robinhood.com/address/${robinhoodPool.manager}`,
    pool: `https://explorer.testnet.chain.robinhood.com/address/${robinhoodPool.poolManager}`,
  },
});

const POSITION_MANAGER = new Interface([
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function getPositionLiquidity(uint256 tokenId) view returns (uint128)',
  'function getPoolAndPositionInfo(uint256 tokenId) view returns ((address,address,uint24,int24,address),uint256)',
]);
const POOL_MANAGER = new Interface(['function extsload(bytes32 slot) view returns (bytes32)']);
const TOKEN = new Interface([
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function balanceOf(address owner) view returns (uint256)',
]);

const POOL_STATE_SLOT = 6n;
const OFFSET_FEE_GROWTH_GLOBAL0 = 1n;
const OFFSET_FEE_GROWTH_GLOBAL1 = 2n;
const OFFSET_LIQUIDITY = 3n;
const OFFSET_TICKS = 4n;
const OFFSET_POSITIONS = 6n;

const lower = (value) => getAddress(value).toLowerCase();
const isoMs = (value) => new Date(Number(value)).toISOString();
const isoSeconds = (value) => new Date(Number(value) * 1000).toISOString();
const clockOf = (value) => typeof value === 'function' ? value() : value;
const sum = (values) => values.reduce((total, value) => total + value, 0n);

function percentRaw(part, whole, decimals = 6) {
  if (whole === 0n) return null;
  const scale = 10n ** BigInt(decimals);
  const scaled = (part * 100n * scale) / whole;
  return `${formatRaw(scaled, decimals, { trim: false })}`;
}

export { decodeSlot0 } from './uniswap-v4-position.mjs';

export function decodePositionInfo(packed) {
  const value = BigInt(packed);
  return {
    tickLower: Number(BigInt.asIntN(24, value >> 8n)),
    tickUpper: Number(BigInt.asIntN(24, value >> 32n)),
    hasSubscriber: (value & 0xffn) === 1n,
    poolIdPrefix: value >> 56n,
  };
}

export function computeFees(input) {
  const fees = sdkPositionFees(input);
  return { ...fees, status: fees.amount0 === 0n && fees.amount1 === 0n ? 'zero' : 'live' };
}

export function usdgPerTslaScaled(sqrtPriceX96) {
  // token0 is USDG (6 decimals) and token1 is TSLA (18 decimals).
  return quotePerBaseScaled({ sqrtPriceX96, quoteDecimals: 6, baseDecimals: 18 });
}

export function tslaPerUsdgScaled(sqrtPriceX96) {
  return basePerQuoteScaled({ sqrtPriceX96, quoteDecimals: 6, baseDecimals: 18 });
}

// Token1 (TSLA) is valued in token0 (USDG) at the same pool price. Both inputs and the
// result are raw base units, so no floating point enters the comparison.
export function valueUsdgRaw({ usdgRaw = 0n, tslaRaw = 0n, sqrtPriceX96 }) {
  return valueInQuoteRaw({ quoteRaw: usdgRaw, baseRaw: tslaRaw, sqrtPriceX96 });
}

export function positionKeyFor({ owner = robinhoodPool.manager, tickLower, tickUpper, tokenId }) {
  return keccak256(solidityPacked(['address', 'int24', 'int24', 'bytes32'],
    [owner, tickLower, tickUpper, toBeHex(BigInt(tokenId), 32)]));
}

export function positionSlotFor(poolId, positionKey) {
  const stateSlot = BigInt(keccak256(abi.encode(['bytes32', 'uint256'], [poolId, POOL_STATE_SLOT])));
  return BigInt(keccak256(abi.encode(['bytes32', 'uint256'], [positionKey, stateSlot + OFFSET_POSITIONS])));
}

function feeAccounting({ feeState, tick, tickLower, tickUpper, liquidity }) {
  const fees = computeFees({ liquidity, tick, tickLower, tickUpper, feeState });
  return {
    status: fees.status,
    usdg: { raw: fees.amount0.toString(), decimals: 6, formatted: formatRaw(fees.amount0, 6) },
    tsla: { raw: fees.amount1.toString(), decimals: 18, formatted: formatRaw(fees.amount1, 18) },
    accounting: {
      positionKey: feeState.positionKey,
      salt: String(feeState.salt),
      feeGrowthInside0X128: fees.inside0.toString(),
      feeGrowthInside1X128: fees.inside1.toString(),
      feeGrowthInside0LastX128: String(feeState.positionLast0),
      feeGrowthInside1LastX128: String(feeState.positionLast1),
    },
  };
}

function gasCosts(gas) {
  if (!gas) return { status: 'unavailable', native: null, transactions: [], note: 'Gas receipts were not read.' };
  const successful = gas.transactions ?? [];
  const missing = gas.missing ?? [];
  return {
    status: gas.status ?? (missing.length ? 'partial' : 'complete'),
    swaps: gas.swaps ?? null,
    native: { wei: String(gas.wei), eth: formatRaw(gas.wei, 18, { trim: false }) },
    transactions: successful.map((item) => ({ ...item,
      gasUsed: String(item.gasUsed), effectiveGasPrice: String(item.effectiveGasPrice), feeWei: String(item.feeWei) })),
    missing,
    note: missing.length ? `Missing receipts for ${missing.join(', ')}.` : 'Every attributable setup and mint receipt was read.',
  };
}

function costConversion({ gas, conversion, differenceRaw }) {
  if (conversion === 'historical') {
    const receiptCost = historicalGasCost('ETH', gas);
    if (receiptCost) return { status: differenceRaw == null ? 'partial' : 'converted',
      gasUsdgRaw: String(receiptCost.microUsd), netRaw: differenceRaw == null ? null : String(differenceRaw - receiptCost.microUsd),
      conversion: receiptCost.conversion, note: 'Gas valued at the historical rate for each testnet receipt.' };
  }
  const gasWei = gas?.native?.wei ?? gas?.wei;
  if (!gas || gasWei == null) return { status: 'missing-gas', gasUsdgRaw: null, netRaw: null, conversion: null };
  if (!conversion?.usdgRawPerEth) {
    return { status: 'missing-conversion', gasUsdgRaw: null, netRaw: null, conversion: null,
      note: 'No time-aligned ETH to USDG conversion is configured. The comparison below is gross of gas.' };
  }
  const gasUsdgRaw = (BigInt(gasWei) * BigInt(conversion.usdgRawPerEth)) / 10n ** 18n;
  const netRaw = differenceRaw != null && gas.status === 'complete' ? differenceRaw - gasUsdgRaw : null;
  return { status: netRaw == null ? 'partial' : 'converted', gasUsdgRaw: gasUsdgRaw.toString(), netRaw: netRaw?.toString() ?? null,
    conversion: { usdgRawPerEth: String(conversion.usdgRawPerEth), source: conversion.source, at: conversion.at },
    note: netRaw == null ? 'Gas is known, but a complete gross comparison is not available.' : 'Gas is subtracted once from the gross comparison.' };
}

export function unavailableSnapshot(error, now = Date.now()) {
  const at = clockOf(now);
  return {
    schemaVersion: 1,
    status: 'unavailable',
    stale: false,
    source: 'rpc',
    readAt: null,
    servedAt: isoMs(at),
    error: String(error?.message ?? error),
    asOf: null,
    network: { ...ROBINHOOD_NETWORK, chainId: ROBINHOOD_NETWORK.chainId.toString() },
    venue: 'Uniswap v4',
    pair: { label: 'USDG / TSLA', quote: 'USDG', base: 'TSLA' },
    manager: robinhoodPool.manager,
    poolId: robinhoodPool.id,
    tokenId: String(ROBINHOOD_POSITION.tokenId),
    owner: { expected: ROBINHOOD_POSITION.owner, observed: null, matches: null },
    pool: null,
    position: null,
    amounts: null,
    fees: { status: 'unavailable', usdg: null, tsla: null, accounting: null },
    valuation: null,
    costs: null,
    custody: { managedIdle: { status: 'not-established' }, ownerWallet: null },
    evidence: ROBINHOOD_POSITION.evidence,
    notes: ['The RPC read failed. No amount, fee or P&L is asserted; this is not a zero balance.'],
  };
}

export function buildRobinhoodSnapshot({
  now = Date.now(), readAt = now, source = 'rpc', status = 'live', stale = false, error = null,
  block, chainId = ROBINHOOD_NETWORK.chainId,
  owner, tokenId = ROBINHOOD_POSITION.tokenId, tickLower = ROBINHOOD_OPENING.tickLower, tickUpper = ROBINHOOD_OPENING.tickUpper,
  liquidity = 0n, slot0, poolLiquidity = 0n, feeState = null, feeError = null,
  wallet = null, gas = null, conversion = null, tokenMeta = null,
  opening = ROBINHOOD_OPENING,
} = {}) {
  if (!block?.number || !block?.hash || block?.timestamp == null) return unavailableSnapshot('A complete block reference is required', now);
  if (BigInt(chainId) !== ROBINHOOD_NETWORK.chainId) return unavailableSnapshot('The RPC is not Robinhood Chain testnet (46630)', now);
  if (slot0 == null) return unavailableSnapshot('The pool state was not read', now);

  const decoded = decodeSlot0(slot0);
  const positionKey = positionKeyFor({ tickLower, tickUpper, tokenId });
  const amountsUp = positionAmountsAt(liquidity, decoded.sqrtPriceX96, tickLower, tickUpper, { roundUp: true, currentTick: decoded.tick });
  const amountsDown = positionAmountsAt(liquidity, decoded.sqrtPriceX96, tickLower, tickUpper);
  const ownerMatches = owner ? lower(owner) === lower(ROBINHOOD_POSITION.owner) : null;
  const liquidityMatchesOpening = BigInt(liquidity) === BigInt(opening.liquidity);
  const ticksMatchOpening = tickLower === opening.tickLower && tickUpper === opening.tickUpper;
  const feeGrowthLastAtOpening = feeState != null && BigInt(feeState.positionLast0) === 0n && BigInt(feeState.positionLast1) === 0n;
  const flowsReconciled = ownerMatches === true && liquidityMatchesOpening && ticksMatchOpening && feeGrowthLastAtOpening;
  const effectiveStatus = ownerMatches === false ? 'owner-mismatch' : BigInt(liquidity) === 0n ? 'empty' : status;

  const feeResult = feeError ? { status: 'unavailable', usdg: null, tsla: null, accounting: null, error: String(feeError?.message ?? feeError) }
    : effectiveStatus === 'empty' ? { status: 'empty',
      usdg: { raw: '0', decimals: 6, formatted: '0' }, tsla: { raw: '0', decimals: 18, formatted: '0' },
      accounting: { positionKey, salt: String(tokenId), feeGrowthInside0X128: '0', feeGrowthInside1X128: '0',
        feeGrowthInside0LastX128: '0', feeGrowthInside1LastX128: '0' } }
      : feeState ? feeAccounting({ feeState: { ...feeState, positionKey, salt: tokenId }, tick: decoded.tick, tickLower, tickUpper, liquidity })
        : { status: 'unavailable', usdg: null, tsla: null, accounting: { positionKey, salt: String(tokenId) }, error: 'Fee growth state was not read' };

  const defaultMeta = { usdg: { symbol: 'USDG', decimals: 6 }, tsla: { symbol: 'TSLA', decimals: 18 } };
  const meta = tokenMeta ?? defaultMeta;
  const priceUsdgPerTsla = usdgPerTslaScaled(decoded.sqrtPriceX96);
  const priceTslaPerUsdg = tslaPerUsdgScaled(decoded.sqrtPriceX96);

  const common = {
    schemaVersion: 1,
    status: effectiveStatus,
    stale,
    source,
    readAt: isoMs(readAt),
    servedAt: isoMs(clockOf(now)),
    error: error ? String(error.message ?? error) : null,
    asOf: { block: String(block.number), hash: block.hash, timestamp: isoSeconds(block.timestamp), timestampSeconds: String(block.timestamp) },
    network: { name: ROBINHOOD_NETWORK.name, chainId: ROBINHOOD_NETWORK.chainId.toString(), chainIdDecimal: ROBINHOOD_NETWORK.chainIdDecimal },
    venue: 'Uniswap v4',
    pair: {
      label: 'USDG / TSLA',
      quote: { symbol: meta.usdg?.symbol ?? 'USDG', address: robinhoodPool.key[0], decimals: Number(meta.usdg?.decimals ?? 6) },
      base: { symbol: meta.tsla?.symbol ?? 'TSLA', address: robinhoodPool.key[1], decimals: Number(meta.tsla?.decimals ?? 18) },
      tokenOrder: [robinhoodPool.key[0], robinhoodPool.key[1]],
      price: { usdgPerTsla: priceUsdgPerTsla == null ? null : formatRaw(priceUsdgPerTsla, 18),
        tslaPerUsdg: priceTslaPerUsdg == null ? null : formatRaw(priceTslaPerUsdg, 18) },
    },
    manager: robinhoodPool.manager,
    poolId: robinhoodPool.id,
    tokenId: String(tokenId),
    owner: { expected: ROBINHOOD_POSITION.owner, observed: owner ?? null, matches: ownerMatches },
    pool: { sqrtPriceX96: decoded.sqrtPriceX96.toString(), tick: decoded.tick, liquidity: BigInt(poolLiquidity).toString(),
      protocolFee: decoded.protocolFee, lpFee: decoded.lpFee },
    position: { tickLower, tickUpper, liquidity: BigInt(liquidity).toString(), inRange: amountsUp.inRange, rangeStatus: amountsUp.status,
      positionKey, salt: String(tokenId), liquidityMatchesOpening, ticksMatchOpening, flowsReconciled },
    amounts: { status: effectiveStatus === 'empty' ? 'zero' : 'live', rounding: 'up',
      withdrawableRounding: 'down',
      usdg: { raw: amountsUp.amount0.toString(), decimals: 6, formatted: formatRaw(amountsUp.amount0, 6) },
      tsla: { raw: amountsUp.amount1.toString(), decimals: 18, formatted: formatRaw(amountsUp.amount1, 18) },
      withdrawable: { usdg: amountsDown.amount0.toString(), tsla: amountsDown.amount1.toString() } },
    fees: feeResult,
    evidence: ROBINHOOD_POSITION.evidence,
    opening: { block: String(opening.block), hash: opening.hash, blockHash: opening.blockHash, tokenId: String(opening.tokenId),
      liquidity: String(opening.liquidity), tickLower: opening.tickLower, tickUpper: opening.tickUpper,
      amounts: { usdg: { raw: String(opening.usdgRaw), decimals: 6, formatted: formatRaw(opening.usdgRaw, 6) },
        tsla: { raw: String(opening.tslaRaw), decimals: 18, formatted: formatRaw(opening.tslaRaw, 18) } } },
    custody: {
      managedIdle: { status: 'not-established', includedInBenchmark: false,
        note: 'No Robinhood desk vault or custody proof links wallet balances to the desk, so idle inventory is not counted.' },
      ownerWallet: wallet ? { status: 'context-only', includedInBenchmark: false,
        usdg: { raw: String(wallet.usdgRaw), decimals: 6, formatted: formatRaw(wallet.usdgRaw, 6) },
        tsla: { raw: String(wallet.tslaRaw), decimals: 18, formatted: formatRaw(wallet.tslaRaw, 18) } } : null,
    },
  };

  if (effectiveStatus === 'empty') {
    return { ...common, valuation: null, costs: gasCosts(gas), net: null,
      notes: ['The position exists but has zero liquidity. Amounts and fees are genuine zeros; no P&L is asserted because any withdrawal is outside this read.'] };
  }

  const holdRaw = valueUsdgRaw({ usdgRaw: opening.usdgRaw, tslaRaw: opening.tslaRaw, sqrtPriceX96: decoded.sqrtPriceX96 });
  const principalRaw = valueUsdgRaw({ usdgRaw: amountsUp.amount0, tslaRaw: amountsUp.amount1, sqrtPriceX96: decoded.sqrtPriceX96 });
  const feesKnown = feeResult.status === 'zero' || feeResult.status === 'live';
  const feesRaw = feesKnown ? valueUsdgRaw({ usdgRaw: feeResult.usdg.raw, tslaRaw: feeResult.tsla.raw, sqrtPriceX96: decoded.sqrtPriceX96 }) : null;
  const lpTotalRaw = feesRaw == null ? null : principalRaw + feesRaw;
  const differenceRaw = lpTotalRaw == null ? null : lpTotalRaw - holdRaw;
  const principalDifferenceRaw = principalRaw - holdRaw;
  const costs = gasCosts(gas);
  const net = costConversion({ gas: costs, conversion, differenceRaw });

  return { ...common,
    valuation: {
      status: differenceRaw == null ? 'fees-unavailable' : 'complete',
      quote: 'USDG',
      unit: 'USDG base units (6 decimals)',
      priceBasis: 'Same block pool price for the LP and the opening basket.',
      holdBasis: 'Actual mint deposit, not the Permit2 approval caps.',
      openingHold: { usdgRaw: String(opening.usdgRaw), tslaRaw: String(opening.tslaRaw) },
      lpPrincipalRaw: principalRaw.toString(),
      lpFeesRaw: feesRaw?.toString() ?? null,
      lpTotalRaw: lpTotalRaw?.toString() ?? null,
      holdRaw: holdRaw.toString(),
      differenceRaw: differenceRaw?.toString() ?? null,
      principalDifferenceRaw: principalDifferenceRaw.toString(),
      differencePct: differenceRaw == null ? null : percentRaw(differenceRaw, holdRaw),
      formatted: { lpPrincipal: formatRaw(principalRaw, 6), lpFees: feesRaw == null ? null : formatRaw(feesRaw, 6),
        lpTotal: lpTotalRaw == null ? null : formatRaw(lpTotalRaw, 6), hold: formatRaw(holdRaw, 6),
        difference: differenceRaw == null ? null : formatRaw(differenceRaw, 6) },
    },
    costs,
    net,
    notes: [
      'Opening basket uses the actual mint deposit (2339 USDG base units and 15999999998131 TSLA base units), not the 10000 / 32000000000000 approval caps.',
      'Principal rounds up to the nearest base unit to match mint semantics; fees and USDG valuations round down.',
      'Gas covers the two token approvals, two Permit2 approvals and the mint. It is listed in native ETH and subtracted at most once when a conversion is configured.',
      'Owner wallet balances are context only; they are not counted as managed desk inventory without custody evidence.',
      liquidityMatchesOpening && ticksMatchOpening && ownerMatches
        ? `Interval: opening block ${opening.block} to snapshot block ${block.number}. Position liquidity, ticks and NFT owner match the opening facts.`
        : `Interval: opening block ${opening.block} to snapshot block ${block.number}. Liquidity, ticks or ownership differ from the opening facts; external flows are outside this comparison.`,
      flowsReconciled
        ? 'Fee-growth-at-last-update is still zero, so no collection or liquidity update is reflected in this position. The comparison excludes any external wallet flow.'
        : 'Fee-growth-at-last-update, liquidity, ticks or ownership changed (or the fee state is unavailable), so collections and external flows are outside this comparison.',
    ] };
}

async function call(rpc, to, iface, method, args, blockTag) {
  const value = await rpc('eth_call', [{ to, data: iface.encodeFunctionData(method, args) }, blockTag]);
  return iface.decodeFunctionResult(method, value);
}

async function readBlock(rpc, blockTag) {
  const block = await rpc('eth_getBlockByNumber', [blockTag, false]);
  if (!block?.number || !block?.hash || block?.timestamp == null) throw new Error('The RPC did not return a complete block');
  return { number: BigInt(block.number), hash: block.hash, timestamp: BigInt(block.timestamp), raw: block };
}

async function readToken(rpc, address, method, args, blockTag, fallback) {
  try {
    const [value] = await call(rpc, address, TOKEN, method, args, blockTag);
    return value;
  } catch {
    return fallback;
  }
}

export async function readRobinhoodGas(rpc, transactions) {
  const receipts = await Promise.all(transactions.map(async (item) => {
    try {
      const receipt = await rpc('eth_getTransactionReceipt', [item.hash]);
      if (receipt?.transactionHash?.toLowerCase() !== item.hash.toLowerCase() || receipt.status !== '0x1') return { item, missing: true };
      const gasUsed = BigInt(receipt.gasUsed);
      const effectiveGasPrice = BigInt(receipt.effectiveGasPrice ?? receipt.gasPrice);
      return { item, gasUsed, effectiveGasPrice, feeWei: gasUsed * effectiveGasPrice, swapCount: receiptSwapCount(item.hash, receipt) };
    } catch {
      return { item, missing: true };
    }
  }));
  const found = receipts.filter((receipt) => !receipt.missing);
  return {
    status: found.length === receipts.length ? 'complete' : found.length ? 'partial' : 'unavailable',
    swaps: positionSwapCosts(receipts.map(row => ({ hash: row.item.hash, swapCount: row.swapCount }))),
    wei: sum(found.map((receipt) => receipt.feeWei)),
    transactions: found.map(({ item, gasUsed, effectiveGasPrice, feeWei }) => ({ hash: item.hash, label: item.label,
      gasUsed, effectiveGasPrice, feeWei, status: 'settled' })),
    missing: receipts.filter((receipt) => receipt.missing).map(({ item }) => item.hash),
  };
}

export async function readRobinhoodPosition({ rpc = robinhoodTestnetRpc, blockTag = 'latest', now = Date.now, conversion = 'historical' } = {}) {
  const chainId = BigInt(await rpc('eth_chainId', []));
  if (chainId !== ROBINHOOD_NETWORK.chainId) throw new Error(`Expected Robinhood Chain testnet 46630, got ${chainId}`);
  const block = await readBlock(rpc, blockTag);
  const pinned = block.raw.number;
  const [owner, liquidity, poolInfo] = await Promise.all([
    call(rpc, robinhoodPool.manager, POSITION_MANAGER, 'ownerOf', [ROBINHOOD_POSITION.tokenId], pinned),
    call(rpc, robinhoodPool.manager, POSITION_MANAGER, 'getPositionLiquidity', [ROBINHOOD_POSITION.tokenId], pinned),
    call(rpc, robinhoodPool.manager, POSITION_MANAGER, 'getPoolAndPositionInfo', [ROBINHOOD_POSITION.tokenId], pinned),
  ]);
  const [key, packed] = poolInfo;
  const decoded = decodePositionInfo(packed);
  const keyHash = keccak256(abi.encode(['(address,address,uint24,int24,address)'], [key]));
  if (keyHash !== robinhoodPool.id) throw new Error('The NFT pool key does not match the verified pool');
  if (decoded.poolIdPrefix !== (BigInt(robinhoodPool.id) >> 56n)) throw new Error('The NFT position info does not match the verified pool');
  const expectedKey = robinhoodPool.key;
  if (key.length !== 5 || lower(key[0]) !== lower(expectedKey[0]) || lower(key[1]) !== lower(expectedKey[1]) ||
    Number(key[2]) !== Number(expectedKey[2]) || Number(key[3]) !== Number(expectedKey[3]) || key[4] !== expectedKey[4]) {
    throw new Error('The NFT currencies, fee or tick spacing differ from the verified deployment');
  }

  const stateSlot = BigInt(keccak256(abi.encode(['bytes32', 'uint256'], [robinhoodPool.id, POOL_STATE_SLOT])));
  const slot = (offset) => toBeHex(stateSlot + BigInt(offset), 32);
  const word = async (slotKey) => {
    const [value] = await call(rpc, robinhoodPool.poolManager, POOL_MANAGER, 'extsload', [slotKey], pinned);
    return BigInt(value);
  };
  const [slot0, poolLiquidity] = await Promise.all([word(slot(0)), word(slot(OFFSET_LIQUIDITY))]);
  const positionKey = positionKeyFor({ tickLower: decoded.tickLower, tickUpper: decoded.tickUpper, tokenId: ROBINHOOD_POSITION.tokenId });
  const positionSlot = positionSlotFor(robinhoodPool.id, positionKey);
  const positionWord = await word(toBeHex(positionSlot, 32));
  if (BigInt.asUintN(128, positionWord) !== liquidity[0]) throw new Error('The position key and NFT salt do not reproduce the reported liquidity');

  let feeState = null;
  let feeError = null;
  try {
    const tickSlot = (tick) => BigInt(keccak256(abi.encode(['int24', 'uint256'], [tick, stateSlot + OFFSET_TICKS])));
    const [global0, global1, lowerOutside0, lowerOutside1, upperOutside0, upperOutside1, positionLast0, positionLast1] = await Promise.all([
      word(slot(OFFSET_FEE_GROWTH_GLOBAL0)), word(slot(OFFSET_FEE_GROWTH_GLOBAL1)),
      word(toBeHex(tickSlot(decoded.tickLower) + 1n, 32)), word(toBeHex(tickSlot(decoded.tickLower) + 2n, 32)),
      word(toBeHex(tickSlot(decoded.tickUpper) + 1n, 32)), word(toBeHex(tickSlot(decoded.tickUpper) + 2n, 32)),
      word(toBeHex(positionSlot + 1n, 32)), word(toBeHex(positionSlot + 2n, 32)),
    ]);
    feeState = { global0, global1, lowerOutside0, lowerOutside1, upperOutside0, upperOutside1, positionLast0, positionLast1 };
  } catch (error) {
    feeError = error;
  }

  const [usdgSymbol, tslaSymbol, usdgDecimals, tslaDecimals, usdgBalance, tslaBalance] = await Promise.all([
    readToken(rpc, expectedKey[0], 'symbol', [], pinned, 'USDG'), readToken(rpc, expectedKey[1], 'symbol', [], pinned, 'TSLA'),
    readToken(rpc, expectedKey[0], 'decimals', [], pinned, 6), readToken(rpc, expectedKey[1], 'decimals', [], pinned, 18),
    readToken(rpc, expectedKey[0], 'balanceOf', [owner[0]], pinned, null),
    readToken(rpc, expectedKey[1], 'balanceOf', [owner[0]], pinned, null),
  ]);
  const wallet = usdgBalance == null || tslaBalance == null ? null : { usdgRaw: BigInt(usdgBalance), tslaRaw: BigInt(tslaBalance) };
  const gas = await readRobinhoodGas(rpc, ROBINHOOD_SETUP_TRANSACTIONS);
  const after = await readBlock(rpc, block.raw.number);
  if (after.hash !== block.hash) throw new Error('The canonical block changed during the read');

  return buildRobinhoodSnapshot({
    now, readAt: clockOf(now), block, chainId, owner: owner[0], tokenId: ROBINHOOD_POSITION.tokenId,
    tickLower: decoded.tickLower, tickUpper: decoded.tickUpper, liquidity: liquidity[0], slot0, poolLiquidity,
    feeState, feeError, wallet, gas, conversion,
    tokenMeta: { usdg: { symbol: usdgSymbol, decimals: Number(usdgDecimals) }, tsla: { symbol: tslaSymbol, decimals: Number(tslaDecimals) } },
  });
}

const defaultStore = (globalThis.__makermindRobinhoodPosition ??= { at: 0, snapshot: null });

export async function readRobinhoodPositionCached({
  store = defaultStore, read = readRobinhoodPosition, now = Date.now, maxAgeMs = 60_000, ...options
} = {}) {
  const at = clockOf(now);
  if (store.snapshot && at - store.at < maxAgeMs) {
    return { ...store.snapshot, source: 'cache', servedFromCache: true, servedAt: isoMs(at) };
  }
  try {
    const snapshot = await read({ ...options, now });
    store.at = at;
    store.snapshot = snapshot;
    return snapshot;
  } catch (error) {
    const message = String(error?.message ?? error);
    if (store.snapshot) {
      return { ...store.snapshot, status: 'cached', stale: true, source: 'cache', servedFromCache: true,
        servedAt: isoMs(at), error: message,
        notes: [...(store.snapshot.notes ?? []), `RPC refresh failed at ${isoMs(at)}: ${message}. The values and as-of block are from the original read.`] };
    }
    return unavailableSnapshot(message, at);
  }
}
