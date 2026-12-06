// The funded MakerMind SaucerSwap V2 position on Hedera testnet: NFT serial 493 in vault
// 0.0.11721019, USDC / tSTOCK 0.30%. The mint deposited 5 USDC and 5 tSTOCK. A settled 60%
// reduction collected 2.999999 of each to the vault, and the owner later withdrew those proceeds.
// This module keeps the current LP, the collected flow and the opening basket separate so the
// comparison is not overstated by counting either side twice.
import { historicalGasCost, positionSwapCosts, receiptSwapCount } from './funded-gas.mjs';
import { Interface, getAddress } from 'ethers';
import {
  Q128, basePerQuoteScaled, feeGrowthInside, formatRaw, positionAmountsAt, quotePerBaseScaled,
  valueInQuoteRaw, wrapUint256,
} from './uniswap-math.mjs';

const abiUint = (value) => BigInt(value);

export const HEDERA_TESTNET = Object.freeze({ name: 'Hedera testnet', chainId: 296n, chainIdDecimal: 296 });

const USDC = Object.freeze({ id: '0.0.429274', address: '0x0000000000000000000000000000000000068cda', symbol: 'USDC', decimals: 6 });
const TSTOCK = Object.freeze({ id: '0.0.11720127', address: '0x0000000000000000000000000000000000b2d5bf', symbol: 'tSTOCK', decimals: 6 });

export const SAUCERSWAP_OPENING = Object.freeze({
  block: 43899168n,
  blockHash: '0x34a775722a904b6b06fe28e9a0df8bcbeb3086f6af99aeb704407f3bdd3bf75e9572e47e8118d21098a662f4a2a7ad47',
  txId: '0.0.11720073-1796344446-565751363',
  txHash: '0x1808d37d1bbaeb276e732440a9f93bb1c87402aac749103714a2e5a296cad035',
  timestamp: '1796344452.249107104',
  liquidity: 169187499n,
  usdcRaw: 5000000n,
  tstockRaw: 5000000n,
});

export const SAUCERSWAP_REDUCTION = Object.freeze({
  block: 43899241n,
  blockHash: '0x9039f0ec40493fa30780f964b21b89bba29f209845932b3a72ab1fe9ceb18e891487dcb2d401dc931cb1a40bf726eff0',
  txId: '0.0.11719995-1796344595-260474189',
  txHash: '0xe0ffd9ca43a1d206e2ca481649f8081e6232a7f4aed9b018c0df595ef58eaed0',
  timestamp: '1796344601.213961104',
  liquidity: 101512499n,
  remainingLiquidity: 67675000n,
  collectedUsdcRaw: 2999999n,
  collectedTstockRaw: 2999999n,
});

export const SAUCERSWAP_WITHDRAWAL = Object.freeze({
  block: 43899380n,
  blockHash: '0x52b7c99a55ee34504e389c67cd4e4ee5b90d40683755d2034a6bec18a3f0a2e895c7bf32496b14b8f6eb1ab9827d8c9d',
  txId: '0.0.11720073-1796344881-093155646',
  txHash: '0xe1025a63fb6db73e6c3773b7f753b2c51fa155e61dbf00ff581b78e6a3d35801',
  timestamp: '1796344885.203051677',
});

export const SAUCERSWAP_APPROVAL = Object.freeze({
  block: 43899233n,
  blockHash: '0x82d4c875ed8a26db557072cd0a30e192ad4b369a941296dedc5694e26ac2f1b2754575fdc230bf003e6172e58e8e8a12',
  txId: '0.0.11720073-1796344581-008033303',
  txHash: '0x821d2bb5d78a36238bcc28a33aa97739aea6de16e352c3ff3ae4ec87f95ef1f2',
  timestamp: '1796344585.973837104',
});

export const SAUCERSWAP_COSTS = Object.freeze([
  { id: 'mint', txId: SAUCERSWAP_OPENING.txId, label: 'Mint position NFT 493', block: SAUCERSWAP_OPENING.block, hash: SAUCERSWAP_OPENING.txHash },
  { id: 'approval', txId: SAUCERSWAP_APPROVAL.txId, label: 'Owner approves the 60% reduction', block: SAUCERSWAP_APPROVAL.block, hash: SAUCERSWAP_APPROVAL.txHash },
  { id: 'reduction', txId: SAUCERSWAP_REDUCTION.txId, label: 'Reduce 60% and collect proceeds', block: SAUCERSWAP_REDUCTION.block, hash: SAUCERSWAP_REDUCTION.txHash },
  { id: 'withdrawal', txId: SAUCERSWAP_WITHDRAWAL.txId, label: 'Owner withdraws collected proceeds', block: SAUCERSWAP_WITHDRAWAL.block, hash: SAUCERSWAP_WITHDRAWAL.txHash },
]);

export const SAUCERSWAP_POSITION = Object.freeze({
  network: HEDERA_TESTNET,
  venue: 'SaucerSwap V2',
  owner: '0.0.11720073',
  vault: '0.0.11721019',
  vaultAddress: '0x0000000000000000000000000000000000b2d93b',
  manager: '0.0.1308184',
  managerAddress: '0x000000000000000000000000000000000013f618',
  nft: '0.0.1310436',
  serial: 493n,
  pool: '0.0.11720262',
  poolAddress: '0x0000000000000000000000000000000000b2d646',
  fee: 3000,
  tickLower: -600,
  tickUpper: 600,
  quote: USDC,
  base: TSTOCK,
  opening: SAUCERSWAP_OPENING,
  reduction: SAUCERSWAP_REDUCTION,
  withdrawal: SAUCERSWAP_WITHDRAWAL,
  approval: SAUCERSWAP_APPROVAL,
  costs: SAUCERSWAP_COSTS,
  evidence: {
    mint: `https://hashscan.io/testnet/transaction/${SAUCERSWAP_OPENING.txHash}`,
    reduction: `https://hashscan.io/testnet/transaction/${SAUCERSWAP_REDUCTION.txHash}`,
    withdrawal: `https://hashscan.io/testnet/transaction/${SAUCERSWAP_WITHDRAWAL.txHash}`,
    approval: `https://hashscan.io/testnet/transaction/${SAUCERSWAP_APPROVAL.txHash}`,
    vault: 'https://hashscan.io/testnet/contract/0.0.11721019',
    nft: 'https://testnet.mirrornode.hedera.com/api/v1/tokens/0.0.1310436/nfts/493',
    pool: 'https://testnet.mirrornode.hedera.com/api/v1/contracts/0.0.11720262',
    hcs: 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/10',
  },
});

const MANAGER = new Interface([
  'function positions(uint256 tokenSn) view returns(address token0,address token1,uint24 fee,int24 tickLower,int24 tickUpper,uint128 liquidity,uint256 feeGrowthInside0LastX128,uint256 feeGrowthInside1LastX128,uint128 tokensOwed0,uint128 tokensOwed1)',
]);
const POOL = new Interface([
  'function slot0() view returns(uint160 sqrtPriceX96,int24 tick,uint16 observationIndex,uint16 observationCardinality,uint16 observationCardinalityNext,uint8 feeProtocol,bool unlocked)',
  'function token0() view returns(address)',
  'function token1() view returns(address)',
  'function fee() view returns(uint24)',
  'function ticks(int24 tick) view returns(uint128 liquidityGross,int128 liquidityNet,uint256 feeGrowthOutside0X128,uint256 feeGrowthOutside1X128,int56 tickCumulativeOutside,uint160 secondsPerLiquidityOutsideX128,uint32 secondsOutside,bool initialized)',
  'function feeGrowthGlobal0X128() view returns(uint256)',
  'function feeGrowthGlobal1X128() view returns(uint256)',
  'function liquidity() view returns(uint128)',
]);
const TOKEN = new Interface([
  'function decimals() view returns(uint8)',
  'function symbol() view returns(string)',
  'function balanceOf(address owner) view returns(uint256)',
]);

const isoMs = (value) => new Date(Number(value)).toISOString();
const isoSeconds = (value) => new Date(Number(value) * 1000).toISOString();
const clockOf = (value) => typeof value === 'function' ? value() : value;
const sum = (values) => values.reduce((total, value) => total + value, 0n);
const same = (left, right) => getAddress(left).toLowerCase() === getAddress(right).toLowerCase();
const decimal = (raw, digits) => ({ raw: String(raw), decimals: Number(digits), formatted: formatRaw(raw, digits) });

function percentRaw(part, whole, decimals = 6) {
  if (whole === 0n) return null;
  const scaled = (part * 100n * 10n ** BigInt(decimals)) / whole;
  return formatRaw(scaled, decimals, { trim: false });
}

function defaultMirror(path) {
  const base = process.env.MAKERMIND_HEDERA_MIRROR_URL ?? 'https://testnet.mirrornode.hedera.com/api/v1';
  return fetch(`${base}/${path}`, { cache: 'no-store', signal: AbortSignal.timeout(12_000) })
    .then(async (response) => {
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`Hedera Mirror Node returned HTTP ${response.status}`);
      return response.json();
    });
}

function defaultRpc(method, params) {
  const endpoint = process.env.MAKERMIND_HEDERA_RPC_URL ?? 'https://testnet.hashio.io/api';
  return fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12_000) })
    .then(async (response) => {
      if (!response.ok) throw new Error(`Hedera RPC returned HTTP ${response.status}`);
      const result = await response.json();
      if (result.error || result.result === undefined) throw new Error(result.error?.message ?? `${method}: missing result`);
      return result.result;
    });
}

async function call(rpc, to, iface, method, args, block) {
  return iface.decodeFunctionResult(method, await rpc('eth_call', [{ to, data: iface.encodeFunctionData(method, args) }, block]));
}

async function readToken(rpc, address, method, args, block, fallback) {
  try {
    const [value] = await call(rpc, address, TOKEN, method, args, block);
    return value;
  } catch {
    return fallback;
  }
}

export function computeSaucerswapFees({ liquidity, tick, tickLower, tickUpper, feeState }) {
  const size = abiUint(liquidity);
  const inside = feeGrowthInside({ tick, tickLower, tickUpper, global0: feeState.global0, global1: feeState.global1,
    lowerOutside0: feeState.lowerOutside0, lowerOutside1: feeState.lowerOutside1,
    upperOutside0: feeState.upperOutside0, upperOutside1: feeState.upperOutside1 });
  const amount0 = abiUint(feeState.tokensOwed0) +
    (wrapUint256(inside.inside0 - abiUint(feeState.positionLast0)) * size) / Q128;
  const amount1 = abiUint(feeState.tokensOwed1) +
    (wrapUint256(inside.inside1 - abiUint(feeState.positionLast1)) * size) / Q128;
  return { ...inside, amount0, amount1, status: amount0 === 0n && amount1 === 0n ? 'zero' : 'live' };
}

function costRows(gas) {
  if (!gas) return { status: 'unavailable', native: null, transactions: [], missing: [], note: 'Hedera transaction receipts were not read.' };
  return {
    status: gas.status,
    swaps: gas.swaps ?? null,
    native: { tinybar: String(gas.tinybar), hbar: formatRaw(gas.tinybar, 8, { trim: false }) },
    transactions: gas.transactions.map((item) => ({ ...item, tinybar: String(item.tinybar) })),
    missing: gas.missing,
    note: gas.missing.length ? `Missing receipts for ${gas.missing.join(', ')}.` : 'Mint, approval, reduction and withdrawal receipts were read once.',
  };
}

function costConversion({ gas, conversion, differenceRaw }) {
  if (conversion === 'historical') {
    const receiptCost = historicalGasCost('HBAR', gas);
    if (receiptCost) return { status: differenceRaw == null ? 'partial' : 'converted',
      gasUsdcRaw: String(receiptCost.microUsd), netRaw: differenceRaw == null ? null : String(differenceRaw - receiptCost.microUsd),
      conversion: receiptCost.conversion, note: 'Gas valued at the historical rate for each testnet receipt.' };
  }
  if (!gas?.native) return { status: 'missing-gas', gasUsdcRaw: null, netRaw: null, conversion: null };
  if (!conversion?.usdcRawPerHbar) {
    return { status: 'missing-conversion', gasUsdcRaw: null, netRaw: null, conversion: null,
      note: 'No time-aligned HBAR to USDC conversion is configured. The comparison below is gross of gas.' };
  }
  const gasUsdcRaw = (BigInt(gas.native.tinybar) * BigInt(conversion.usdcRawPerHbar)) / 100_000_000n;
  const netRaw = differenceRaw != null && gas.status === 'complete' ? differenceRaw - gasUsdcRaw : null;
  return { status: netRaw == null ? 'partial' : 'converted', gasUsdcRaw: String(gasUsdcRaw), netRaw: netRaw?.toString() ?? null,
    conversion: { usdcRawPerHbar: String(conversion.usdcRawPerHbar), source: conversion.source, at: conversion.at },
    note: netRaw == null ? 'Gas is known, but a complete gross comparison is not available.' : 'Gas is subtracted once from the gross comparison.' };
}

export function unavailableSaucerswapSnapshot(error, now = Date.now()) {
  const at = clockOf(now);
  return {
    schemaVersion: 1,
    venue: 'SaucerSwap V2',
    status: 'unavailable',
    stale: false,
    source: 'rpc',
    readAt: null,
    servedAt: isoMs(at),
    error: String(error?.message ?? error),
    asOf: null,
    network: { name: HEDERA_TESTNET.name, chainId: String(HEDERA_TESTNET.chainId), chainIdDecimal: HEDERA_TESTNET.chainIdDecimal },
    pair: { label: 'USDC / tSTOCK', quote: USDC, base: TSTOCK },
    vault: SAUCERSWAP_POSITION.vault,
    manager: SAUCERSWAP_POSITION.manager,
    nft: SAUCERSWAP_POSITION.nft,
    serial: String(SAUCERSWAP_POSITION.serial),
    pool: SAUCERSWAP_POSITION.pool,
    owner: { expected: SAUCERSWAP_POSITION.vault, observed: null, matches: null },
    position: null,
    amounts: null,
    fees: { status: 'unavailable', quote: null, base: null, accounting: null },
    opening: null,
    flows: null,
    valuation: null,
    costs: null,
    net: null,
    custody: { managedIdle: { status: 'not-established' }, externalFlows: [] },
    evidence: SAUCERSWAP_POSITION.evidence,
    notes: ['The SaucerSwap read failed. No amount, fee or P&L is asserted; this is not a zero balance.'],
  };
}

export function buildSaucerswapSnapshot({
  now = Date.now(), readAt = now, source = 'rpc', status = 'live', stale = false, error = null,
  block, chainId = HEDERA_TESTNET.chainId, evmBlockHash = null, mirrorBlockHash = null,
  positionState, slot0, poolLiquidity = 0n, feeState = null, feeError = null,
  mirrorNft = null, vaultTokens = null, gas = null, conversion = null,
  tokenMeta = null, opening = SAUCERSWAP_OPENING, reduction = SAUCERSWAP_REDUCTION,
  withdrawal = SAUCERSWAP_WITHDRAWAL,
} = {}) {
  if (!block?.number || !block?.hash || block?.timestamp == null) return unavailableSaucerswapSnapshot('A complete block reference is required', now);
  if (BigInt(chainId) !== HEDERA_TESTNET.chainId) return unavailableSaucerswapSnapshot('The RPC is not Hedera testnet (296)', now);
  if (!positionState || slot0 == null) return unavailableSaucerswapSnapshot('The SaucerSwap position or pool state was not read', now);

  const token0 = getAddress(positionState.token0);
  const token1 = getAddress(positionState.token1);
  const expected0 = getAddress(USDC.address);
  const expected1 = getAddress(TSTOCK.address);
  if (!same(token0, expected0) || !same(token1, expected1) || Number(positionState.fee) !== SAUCERSWAP_POSITION.fee) {
    return unavailableSaucerswapSnapshot('The position tokens or fee tier do not match the verified SaucerSwap pool', now);
  }
  const sqrtPriceX96 = BigInt(slot0.sqrtPriceX96);
  const tick = Number(slot0.tick);
  const tickLower = Number(positionState.tickLower);
  const tickUpper = Number(positionState.tickUpper);
  const liquidity = abiUint(positionState.liquidity);
  const observedOwner = mirrorNft?.account_id ?? null;
  const ownerMatches = observedOwner ? observedOwner === SAUCERSWAP_POSITION.vault : null;
  const effectiveStatus = ownerMatches === false ? 'owner-mismatch' : liquidity === 0n ? 'empty' : status;
  const liquidityMatchesLastChange = liquidity === abiUint(reduction.remainingLiquidity);
  const ticksMatchOpening = tickLower === SAUCERSWAP_POSITION.tickLower && tickUpper === SAUCERSWAP_POSITION.tickUpper;
  const flowsReconciled = ownerMatches === true && liquidityMatchesLastChange && ticksMatchOpening;

  const amountsUp = positionAmountsAt(liquidity, sqrtPriceX96, tickLower, tickUpper, { roundUp: true, currentTick: tick });
  const amountsDown = positionAmountsAt(liquidity, sqrtPriceX96, tickLower, tickUpper);
  const principalAmounts = amountsDown;
  const feeResult = feeError ? { status: 'unavailable', amount0: null, amount1: null, accounting: null, error: String(feeError.message ?? feeError) }
    : effectiveStatus === 'empty' ? { status: 'empty', amount0: 0n, amount1: 0n, accounting: null }
      : feeState ? (() => { const fees = computeSaucerswapFees({ liquidity, tick, tickLower, tickUpper, feeState });
        return { status: fees.status, amount0: fees.amount0, amount1: fees.amount1,
          accounting: { feeGrowthInside0X128: fees.inside0.toString(), feeGrowthInside1X128: fees.inside1.toString(),
            feeGrowthInside0LastX128: String(feeState.positionLast0), feeGrowthInside1LastX128: String(feeState.positionLast1),
            tokensOwed0: String(feeState.tokensOwed0), tokensOwed1: String(feeState.tokensOwed1) } }; })()
        : { status: 'unavailable', amount0: null, amount1: null, accounting: null, error: 'Fee growth state was not read' };

  const meta = tokenMeta ?? { quote: { symbol: 'USDC', decimals: 6 }, base: { symbol: 'tSTOCK', decimals: 6 } };
  const priceUsdcPerTstock = quotePerBaseScaled({ sqrtPriceX96, quoteDecimals: 6, baseDecimals: 6 });
  const priceTstockPerUsdc = basePerQuoteScaled({ sqrtPriceX96, quoteDecimals: 6, baseDecimals: 6 });
  const openingValue = valueInQuoteRaw({ quoteRaw: opening.usdcRaw, baseRaw: opening.tstockRaw, sqrtPriceX96 });
  const principal = valueInQuoteRaw({ quoteRaw: principalAmounts.amount0, baseRaw: principalAmounts.amount1, sqrtPriceX96 });
  const collected = valueInQuoteRaw({ quoteRaw: reduction.collectedUsdcRaw, baseRaw: reduction.collectedTstockRaw, sqrtPriceX96 });
  const feesKnown = feeResult.status === 'zero' || feeResult.status === 'live';
  const feesValue = feesKnown ? valueInQuoteRaw({ quoteRaw: feeResult.amount0, baseRaw: feeResult.amount1, sqrtPriceX96 }) : null;
  const totalReturn = feesValue == null ? null : principal + collected + feesValue;
  const difference = totalReturn == null ? null : totalReturn - openingValue;
  const costs = costRows(gas);
  const net = costConversion({ gas: costs, conversion, differenceRaw: difference });

  const idle = (() => {
    if (!vaultTokens) return null;
    const value = (id) => vaultTokens.find((item) => item.token_id === id)?.balance ?? null;
    const usdc = value(USDC.id);
    const tstock = value(TSTOCK.id);
    return usdc == null || tstock == null ? null : { usdcRaw: BigInt(usdc), tstockRaw: BigInt(tstock) };
  })();

  const common = {
    schemaVersion: 1,
    venue: 'SaucerSwap V2',
    status: effectiveStatus,
    stale,
    source,
    readAt: isoMs(readAt),
    servedAt: isoMs(clockOf(now)),
    error: error ? String(error.message ?? error) : null,
    asOf: { block: String(block.number), hash: mirrorBlockHash ?? block.hash, evmHash: evmBlockHash ?? block.hash,
      timestamp: isoSeconds(block.timestamp), timestampSeconds: String(block.timestamp),
      consensusTimestamp: block.consensusTimestamp ?? null },
    network: { name: HEDERA_TESTNET.name, chainId: String(HEDERA_TESTNET.chainId), chainIdDecimal: HEDERA_TESTNET.chainIdDecimal },
    pair: {
      label: 'USDC / tSTOCK',
      quote: { symbol: meta.quote?.symbol ?? 'USDC', id: USDC.id, address: USDC.address, decimals: Number(meta.quote?.decimals ?? 6) },
      base: { symbol: meta.base?.symbol ?? 'tSTOCK', id: TSTOCK.id, address: TSTOCK.address, decimals: Number(meta.base?.decimals ?? 6) },
      tokenOrder: [USDC.address, TSTOCK.address],
      price: { usdcPerTstock: priceUsdcPerTstock == null ? null : formatRaw(priceUsdcPerTstock, 18),
        tstockPerUsdc: priceTstockPerUsdc == null ? null : formatRaw(priceTstockPerUsdc, 18) },
    },
    vault: SAUCERSWAP_POSITION.vault,
    manager: SAUCERSWAP_POSITION.manager,
    nft: SAUCERSWAP_POSITION.nft,
    serial: String(SAUCERSWAP_POSITION.serial),
    pool: SAUCERSWAP_POSITION.pool,
    owner: { expected: SAUCERSWAP_POSITION.vault, observed: observedOwner, matches: ownerMatches },
    position: { tickLower, tickUpper, liquidity: liquidity.toString(), inRange: amountsUp.inRange, rangeStatus: amountsUp.status,
      liquidityMatchesLastChange, ticksMatchOpening, flowsReconciled },
    amounts: { status: effectiveStatus === 'empty' ? 'zero' : 'live', rounding: 'down', withdrawableRounding: 'down',
      quote: decimal(amountsDown.amount0, 6), base: decimal(amountsDown.amount1, 6),
      mintEquivalent: { quote: amountsUp.amount0.toString(), base: amountsUp.amount1.toString() } },
    fees: feeResult.status === 'unavailable'
      ? { status: 'unavailable', quote: null, base: null, error: feeResult.error, accounting: null }
      : { status: feeResult.status, quote: decimal(feeResult.amount0, 6), base: decimal(feeResult.amount1, 6), accounting: feeResult.accounting },
    opening: { block: String(opening.block), blockHash: opening.blockHash, txId: opening.txId, txHash: opening.txHash,
      liquidity: String(opening.liquidity), amounts: { quote: decimal(opening.usdcRaw, 6), base: decimal(opening.tstockRaw, 6) } },
    flows: {
      reduction: { block: String(reduction.block), blockHash: reduction.blockHash, txId: reduction.txId, txHash: reduction.txHash,
        liquidity: String(reduction.liquidity), remainingLiquidity: String(reduction.remainingLiquidity),
        collected: { quote: decimal(reduction.collectedUsdcRaw, 6), base: decimal(reduction.collectedTstockRaw, 6) },
        note: 'Collected to the vault, then withdrawn to the owner. Counted once as return proceeds, not as current desk idle.' },
      withdrawal: { block: String(withdrawal.block), blockHash: withdrawal.blockHash, txId: withdrawal.txId, txHash: withdrawal.txHash },
    },
    costs,
    net,
    custody: {
      managedIdle: idle ? { status: 'established', vault: SAUCERSWAP_POSITION.vault, includedInBenchmark: true,
        quote: decimal(idle.usdcRaw, 6), base: decimal(idle.tstockRaw, 6),
        note: 'Vault idle balances are included once. The collected reduction proceeds were withdrawn to the owner and are shown as return proceeds instead.' }
        : { status: 'unavailable', includedInBenchmark: false, note: 'Vault idle balances were not read.' },
      externalFlows: [{ type: 'collection', txId: reduction.txId, txHash: reduction.txHash,
        quote: decimal(reduction.collectedUsdcRaw, 6), base: decimal(reduction.collectedTstockRaw, 6) },
        { type: 'withdrawal', txId: withdrawal.txId, txHash: withdrawal.txHash,
          quote: decimal(reduction.collectedUsdcRaw, 6), base: decimal(reduction.collectedTstockRaw, 6) }],
    },
    evidence: SAUCERSWAP_POSITION.evidence,
    notes: [
      'Opening basket is the actual mint deposit: 5.000000 USDC and 5.000000 tSTOCK, not a per-position share.',
      'The 60% reduction left 67675000 liquidity units and collected 2.999999 USDC + 2.999999 tSTOCK to the vault. Those proceeds are added once; the later owner withdrawal is a movement of those same proceeds.',
      'Current principal is the withdrawable amount, rounded down. The opening deposit is the actual mint transfer, rounded up by the mint.',
      'Gas is shown in native HBAR. The four mint, approval, reduction and withdrawal receipts are each counted once.',
      'Vault idle inventory is explicit. The position NFT and vault custody establish the managed position; owner wallet balances are not counted.',
      flowsReconciled
        ? 'Current liquidity matches the last settled reduction, ticks match the mint, and the vault still owns the NFT. Collections and the withdrawal are reconciled.'
        : 'Liquidity, ticks or NFT ownership differ from the reconciled reduction/mint facts; external flows are outside this comparison.',
    ],
  };

  if (effectiveStatus === 'empty') {
    return { ...common, valuation: null,
      notes: [...common.notes, 'The position has zero liquidity. Amounts and fees are genuine zeros; no P&L is asserted because a withdrawal is outside this read.'] };
  }

  return { ...common,
    valuation: {
      status: difference == null ? 'fees-unavailable' : 'complete',
      quote: 'USDC',
      unit: 'USDC base units (6 decimals)',
      holdBasis: 'Actual mint deposit, 5.000000 USDC + 5.000000 tSTOCK.',
      openingHoldRaw: openingValue.toString(),
      lpPrincipalRaw: principal.toString(),
      collectedRaw: collected.toString(),
      lpFeesRaw: feesValue?.toString() ?? null,
      totalReturnRaw: totalReturn?.toString() ?? null,
      holdRaw: openingValue.toString(),
      differenceRaw: difference?.toString() ?? null,
      differencePct: difference == null ? null : percentRaw(difference, openingValue),
      formatted: { lpPrincipal: formatRaw(principal, 6), collected: formatRaw(collected, 6),
        lpFees: feesValue == null ? null : formatRaw(feesValue, 6),
        totalReturn: totalReturn == null ? null : formatRaw(totalReturn, 6),
        hold: formatRaw(openingValue, 6), difference: difference == null ? null : formatRaw(difference, 6) },
    } };
}

export async function readSaucerswapGas(mirror, transactions, rpc) {
  const rows = await Promise.all(transactions.map(async (item) => {
    try {
      const [record, receipt] = await Promise.all([mirror(`transactions/${item.txId}`),
        rpc ? rpc('eth_getTransactionReceipt', [item.hash]).catch(() => null) : null]);
      const matches = record?.transactions?.filter(entry => entry.transaction_id === item.txId &&
        entry.nonce === 0 && entry.scheduled === false && entry.result === 'SUCCESS');
      if (matches?.length !== 1) return { item, missing: true };
      const [parent] = matches;
      if (!Number.isSafeInteger(parent.charged_tx_fee) || parent.charged_tx_fee < 0) return { item, missing: true };
      return { item, tinybar: BigInt(parent.charged_tx_fee), transaction: parent, swapCount: receiptSwapCount(item.hash, receipt) };
    } catch {
      return { item, missing: true };
    }
  }));
  const found = rows.filter((row) => !row.missing);
  return {
    status: found.length === rows.length ? 'complete' : found.length ? 'partial' : 'unavailable',
    swaps: positionSwapCosts(rows.map(row => ({ hash: row.item.hash, swapCount: row.swapCount }))),
    tinybar: sum(found.map((row) => row.tinybar)),
    transactions: found.map(({ item, tinybar, transaction }) => ({ id: item.id, label: item.label, txId: item.txId, hash: item.hash,
      block: String(item.block), tinybar, status: transaction.result })),
    missing: rows.filter((row) => row.missing).map(({ item }) => item.txId),
  };
}

export async function readSaucerswapPosition({ rpc = defaultRpc, mirror = defaultMirror, now = Date.now, conversion = 'historical' } = {}) {
  const chainId = BigInt(await rpc('eth_chainId', []));
  if (chainId !== HEDERA_TESTNET.chainId) throw new Error(`Expected Hedera testnet 296, got ${chainId}`);
  const block = await rpc('eth_getBlockByNumber', ['latest', false]);
  if (!block?.number || !block?.hash || block?.timestamp == null) throw new Error('Hedera RPC did not return a complete block');
  const pinned = block.number;
  const [positionState, slot0, token0, token1, fee] = await Promise.all([
    call(rpc, SAUCERSWAP_POSITION.managerAddress, MANAGER, 'positions', [SAUCERSWAP_POSITION.serial], pinned),
    call(rpc, SAUCERSWAP_POSITION.poolAddress, POOL, 'slot0', [], pinned),
    call(rpc, SAUCERSWAP_POSITION.poolAddress, POOL, 'token0', [], pinned),
    call(rpc, SAUCERSWAP_POSITION.poolAddress, POOL, 'token1', [], pinned),
    call(rpc, SAUCERSWAP_POSITION.poolAddress, POOL, 'fee', [], pinned),
  ]);
  if (!same(token0[0], USDC.address) || !same(token1[0], TSTOCK.address) || Number(fee[0]) !== SAUCERSWAP_POSITION.fee) {
    throw new Error('The pool tokens or fee tier do not match the verified SaucerSwap deployment');
  }
  const state = { token0: positionState[0], token1: positionState[1], fee: Number(positionState[2]),
    tickLower: Number(positionState[3]), tickUpper: Number(positionState[4]), liquidity: BigInt(positionState[5]),
    positionLast0: BigInt(positionState[6]), positionLast1: BigInt(positionState[7]),
    tokensOwed0: BigInt(positionState[8]), tokensOwed1: BigInt(positionState[9]) };

  let feeState = null;
  let feeError = null;
  try {
    const [global0, global1, lower, upper, poolLiquidity] = await Promise.all([
      call(rpc, SAUCERSWAP_POSITION.poolAddress, POOL, 'feeGrowthGlobal0X128', [], pinned),
      call(rpc, SAUCERSWAP_POSITION.poolAddress, POOL, 'feeGrowthGlobal1X128', [], pinned),
      call(rpc, SAUCERSWAP_POSITION.poolAddress, POOL, 'ticks', [state.tickLower], pinned),
      call(rpc, SAUCERSWAP_POSITION.poolAddress, POOL, 'ticks', [state.tickUpper], pinned),
      call(rpc, SAUCERSWAP_POSITION.poolAddress, POOL, 'liquidity', [], pinned),
    ]);
    feeState = { global0: BigInt(global0[0]), global1: BigInt(global1[0]),
      lowerOutside0: BigInt(lower[2]), lowerOutside1: BigInt(lower[3]),
      upperOutside0: BigInt(upper[2]), upperOutside1: BigInt(upper[3]),
      positionLast0: state.positionLast0, positionLast1: state.positionLast1,
      tokensOwed0: state.tokensOwed0, tokensOwed1: state.tokensOwed1, poolLiquidity: BigInt(poolLiquidity[0]) };
  } catch (failure) {
    feeError = failure;
  }

  const [usdcSymbol, tstockSymbol, usdcDecimals, tstockDecimals, nft, accounts, mirrorBlock, gas] = await Promise.all([
    readToken(rpc, USDC.address, 'symbol', [], pinned, 'USDC'),
    readToken(rpc, TSTOCK.address, 'symbol', [], pinned, 'tSTOCK'),
    readToken(rpc, USDC.address, 'decimals', [], pinned, 6),
    readToken(rpc, TSTOCK.address, 'decimals', [], pinned, 6),
    mirror(`tokens/${SAUCERSWAP_POSITION.nft}/nfts/${SAUCERSWAP_POSITION.serial}`).catch(() => null),
    mirror(`accounts/${SAUCERSWAP_POSITION.vault}/tokens?limit=100`).catch(() => null),
    mirror(`blocks/${BigInt(block.number)}`).catch(() => null),
    readSaucerswapGas(mirror, SAUCERSWAP_COSTS, rpc),
  ]);
  const after = await rpc('eth_getBlockByNumber', [pinned, false]);
  if (after?.hash !== block.hash) throw new Error('The canonical Hedera EVM block changed during the read');

  return buildSaucerswapSnapshot({
    now, readAt: clockOf(now),
    block: { number: BigInt(block.number), hash: block.hash, timestamp: BigInt(block.timestamp),
      consensusTimestamp: mirrorBlock?.timestamp?.from ?? null },
    chainId, evmBlockHash: block.hash, mirrorBlockHash: mirrorBlock?.hash ?? null,
    positionState: state, slot0: { sqrtPriceX96: BigInt(slot0[0]), tick: Number(slot0[1]) },
    poolLiquidity: feeState?.poolLiquidity ?? 0n, feeState, feeError,
    mirrorNft: nft, vaultTokens: accounts?.tokens ?? null, gas, conversion,
    tokenMeta: { quote: { symbol: usdcSymbol, decimals: Number(usdcDecimals) }, base: { symbol: tstockSymbol, decimals: Number(tstockDecimals) } },
  });
}

const defaultStore = (globalThis.__makermindSaucerswapPosition ??= { at: 0, snapshot: null });

export async function readSaucerswapPositionCached({ store = defaultStore, read = readSaucerswapPosition, now = Date.now, maxAgeMs = 60_000, ...options } = {}) {
  const at = clockOf(now);
  if (store.snapshot && at - store.at < maxAgeMs) {
    return { ...store.snapshot, source: 'cache', servedFromCache: true, servedAt: isoMs(at) };
  }
  try {
    const snapshot = await read({ ...options, now });
    store.at = at;
    store.snapshot = snapshot;
    return snapshot;
  } catch (failure) {
    const message = String(failure?.message ?? failure);
    if (store.snapshot) {
      return { ...store.snapshot, status: 'cached', stale: true, source: 'cache', servedFromCache: true,
        servedAt: isoMs(at), error: message,
        notes: [...(store.snapshot.notes ?? []), `RPC refresh failed at ${isoMs(at)}: ${message}. The values and as-of block are from the original read.`] };
    }
    return unavailableSaucerswapSnapshot(message, at);
  }
}
