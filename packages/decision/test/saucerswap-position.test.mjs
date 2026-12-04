import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  SAUCERSWAP_OPENING, SAUCERSWAP_POSITION, SAUCERSWAP_REDUCTION, buildSaucerswapSnapshot,
  computeSaucerswapFees, readSaucerswapPositionCached, unavailableSaucerswapSnapshot,
} from '../saucerswap-position.mjs';
import { positionAmountsAt, sqrtRatioAtTick } from '../uniswap-math.mjs';

const Q96 = 1n << 96n;
const BLOCK = { number: 43935937n, hash: '0xe9e9097b010942b4c8f372a5efc50218e2c965a7e6e1a99788e4796374260e23',
  timestamp: 1796419782n, consensusTimestamp: '1796419782.977773104' };
const positionState = (overrides = {}) => ({
  token0: SAUCERSWAP_POSITION.quote.address, token1: SAUCERSWAP_POSITION.base.address, fee: 3000,
  tickLower: SAUCERSWAP_POSITION.tickLower, tickUpper: SAUCERSWAP_POSITION.tickUpper,
  liquidity: SAUCERSWAP_REDUCTION.remainingLiquidity, ...overrides,
});
const zeroFeeState = {
  global0: 0n, global1: 0n, lowerOutside0: 0n, lowerOutside1: 0n,
  upperOutside0: 0n, upperOutside1: 0n, positionLast0: 0n, positionLast1: 0n,
  tokensOwed0: 0n, tokensOwed1: 0n,
};
const gas = {
  status: 'complete',
  tinybar: 159033672n,
  transactions: [
    { id: 'mint', label: 'Mint position NFT 493', txId: SAUCERSWAP_OPENING.txId, hash: SAUCERSWAP_OPENING.txHash, block: '43899168', tinybar: 93545256n, status: 'SUCCESS' },
    { id: 'reduction', label: 'Reduce 60% and collect proceeds', txId: SAUCERSWAP_REDUCTION.txId, hash: SAUCERSWAP_REDUCTION.txHash, block: '43899241', tinybar: 42511896n, status: 'SUCCESS' },
  ],
  missing: [],
};

const baseSnapshot = (overrides = {}) => buildSaucerswapSnapshot({
  now: Date.UTC(2026, 11, 4, 21, 30, 0), readAt: Date.UTC(2026, 11, 4, 21, 30, 0),
  block: BLOCK, chainId: 296n, positionState: positionState(), slot0: { sqrtPriceX96: Q96, tick: 0 },
  feeState: zeroFeeState, mirrorNft: { account_id: SAUCERSWAP_POSITION.vault },
  vaultTokens: [{ token_id: SAUCERSWAP_POSITION.quote.id, balance: 0 }, { token_id: SAUCERSWAP_POSITION.base.id, balance: 0 }],
  gas, ...overrides,
});

test('the SaucerSwap report counts the mint, reduction proceeds and withdrawal once', () => {
  const snapshot = baseSnapshot();
  assert.equal(snapshot.status, 'live');
  assert.equal(snapshot.venue, 'SaucerSwap V2');
  assert.equal(snapshot.owner.observed, SAUCERSWAP_POSITION.vault);
  assert.equal(snapshot.owner.matches, true);
  assert.equal(snapshot.position.liquidity, '67675000');
  assert.equal(snapshot.position.flowsReconciled, true);
  assert.equal(snapshot.amounts.quote.raw, '2000000');
  assert.equal(snapshot.amounts.base.raw, '2000000');
  assert.equal(snapshot.valuation.lpPrincipalRaw, '4000000');
  assert.equal(snapshot.valuation.collectedRaw, '5999998');
  assert.equal(snapshot.valuation.lpFeesRaw, '0');
  assert.equal(snapshot.valuation.totalReturnRaw, '9999998');
  assert.equal(snapshot.valuation.holdRaw, '10000000');
  assert.equal(snapshot.valuation.differenceRaw, '-2');
  assert.equal(snapshot.valuation.differencePct, '-0.000020');
  assert.equal(snapshot.costs.native.tinybar, '159033672');
  assert.equal(snapshot.costs.native.hbar, '1.59033672');
  assert.equal(snapshot.net.status, 'missing-conversion');
  assert.equal(snapshot.custody.managedIdle.quote.raw, '0');
  assert.equal(snapshot.custody.managedIdle.base.raw, '0');
  assert.equal(snapshot.flows.reduction.collected.quote.raw, '2999999');
  assert.equal(snapshot.flows.withdrawal.txHash, SAUCERSWAP_POSITION.withdrawal.txHash);
  assert.match(snapshot.notes.at(-1), /reconciled/);
});

test('the total-return formula does not add collected proceeds or fees twice', () => {
  const snapshot = baseSnapshot();
  const principal = BigInt(snapshot.valuation.lpPrincipalRaw);
  const collected = BigInt(snapshot.valuation.collectedRaw);
  const fees = BigInt(snapshot.valuation.lpFeesRaw);
  const hold = BigInt(snapshot.valuation.holdRaw);
  assert.equal(BigInt(snapshot.valuation.totalReturnRaw), principal + collected + fees);
  assert.equal(BigInt(snapshot.valuation.differenceRaw), principal + collected + fees - hold);
  assert.notEqual(BigInt(snapshot.valuation.totalReturnRaw), principal + collected * 2n + fees);
});

test('a nonzero fee is added once, not twice', () => {
  const snapshot = baseSnapshot({ feeState: { ...zeroFeeState, global0: 1n << 128n } });
  const principal = BigInt(snapshot.valuation.lpPrincipalRaw);
  const collected = BigInt(snapshot.valuation.collectedRaw);
  const fees = BigInt(snapshot.valuation.lpFeesRaw);
  const hold = BigInt(snapshot.valuation.holdRaw);
  assert.ok(fees > 0n);
  assert.equal(BigInt(snapshot.valuation.totalReturnRaw), principal + collected + fees);
  assert.notEqual(BigInt(snapshot.valuation.totalReturnRaw), principal + collected + fees * 2n);
  assert.equal(BigInt(snapshot.valuation.differenceRaw), principal + collected + fees - hold);
});

test('below-range, in-range and upper-bound amounts use the SaucerSwap ticks', () => {
  const lower = sqrtRatioAtTick(SAUCERSWAP_POSITION.tickLower);
  const upper = sqrtRatioAtTick(SAUCERSWAP_POSITION.tickUpper);
  const liquidity = SAUCERSWAP_REDUCTION.remainingLiquidity;
  const below = positionAmountsAt(liquidity, lower - 1n, SAUCERSWAP_POSITION.tickLower, SAUCERSWAP_POSITION.tickUpper);
  const inside = positionAmountsAt(liquidity, Q96, SAUCERSWAP_POSITION.tickLower, SAUCERSWAP_POSITION.tickUpper);
  const atUpper = positionAmountsAt(liquidity, upper, SAUCERSWAP_POSITION.tickLower, SAUCERSWAP_POSITION.tickUpper);
  assert.equal(below.status, 'below');
  assert.ok(below.amount0 > 0n && below.amount1 === 0n);
  assert.equal(inside.status, 'in');
  assert.ok(inside.amount0 > 0n && inside.amount1 > 0n);
  assert.equal(atUpper.status, 'upper-bound');
  assert.equal(atUpper.amount0, 0n);
  assert.ok(atUpper.amount1 > 0n);
});

test('SaucerSwap 6/6 decimals quote tSTOCK in USDC at the pool price', () => {
  const snapshot = baseSnapshot();
  assert.equal(snapshot.pair.price.usdcPerTstock, '1');
  assert.equal(snapshot.pair.price.tstockPerUsdc, '1');
  assert.equal(snapshot.opening.amounts.quote.raw, '5000000');
  assert.equal(snapshot.opening.amounts.base.raw, '5000000');
});

test('a proved SaucerSwap zero fee is distinct from an unavailable read', () => {
  const fees = computeSaucerswapFees({ liquidity: SAUCERSWAP_REDUCTION.remainingLiquidity, tick: 0,
    tickLower: -600, tickUpper: 600, feeState: zeroFeeState });
  assert.equal(fees.status, 'zero');
  assert.equal(fees.amount0, 0n);
  assert.equal(fees.amount1, 0n);
  const snapshot = baseSnapshot();
  assert.equal(snapshot.fees.status, 'zero');
  assert.equal(snapshot.fees.quote.raw, '0');
  assert.equal(snapshot.fees.base.raw, '0');
});

test('an unavailable SaucerSwap fee read does not manufacture a difference', () => {
  const snapshot = baseSnapshot({ feeState: null, feeError: new Error('fee growth unavailable') });
  assert.equal(snapshot.fees.status, 'unavailable');
  assert.equal(snapshot.valuation.status, 'fees-unavailable');
  assert.equal(snapshot.valuation.lpFeesRaw, null);
  assert.equal(snapshot.valuation.totalReturnRaw, null);
  assert.equal(snapshot.valuation.differenceRaw, null);
  assert.equal(snapshot.valuation.lpPrincipalRaw, '4000000');
});

test('an owner mismatch or changed liquidity is flagged and not reconciled', () => {
  const mismatch = baseSnapshot({ mirrorNft: { account_id: '0.0.999999' } });
  assert.equal(mismatch.status, 'owner-mismatch');
  assert.equal(mismatch.owner.matches, false);
  assert.equal(mismatch.position.flowsReconciled, false);
  const changed = baseSnapshot({ positionState: positionState({ liquidity: 123n }) });
  assert.equal(changed.position.liquidityMatchesLastChange, false);
  assert.equal(changed.position.flowsReconciled, false);
  assert.match(changed.notes.at(-1), /outside this comparison/);
});

test('a stale SaucerSwap cache keeps the original block and read time', async () => {
  const original = baseSnapshot();
  const store = { at: Date.UTC(2026, 11, 4, 21, 30, 0), snapshot: original };
  const later = Date.UTC(2026, 11, 4, 21, 35, 0);
  const cached = await readSaucerswapPositionCached({ store, now: later, maxAgeMs: 0,
    read: async () => { throw new Error('Hashio unavailable'); } });
  assert.equal(cached.status, 'cached');
  assert.equal(cached.stale, true);
  assert.equal(cached.readAt, original.readAt);
  assert.equal(cached.asOf.block, original.asOf.block);
  assert.equal(cached.asOf.hash, original.asOf.hash);
  assert.equal(cached.servedAt, new Date(later).toISOString());
  assert.match(cached.error, /Hashio unavailable/);
});

test('an unavailable SaucerSwap read has no timestamp or valuation', async () => {
  const snapshot = await readSaucerswapPositionCached({ store: { at: 0, snapshot: null },
    now: Date.UTC(2026, 11, 4, 21, 35, 0), maxAgeMs: 0,
    read: async () => { throw new Error('connect ECONNREFUSED'); } });
  assert.equal(snapshot.status, 'unavailable');
  assert.equal(snapshot.readAt, null);
  assert.equal(snapshot.asOf, null);
  assert.equal(snapshot.valuation, null);
  assert.equal(snapshot.amounts, null);
  assert.equal(snapshot.fees.status, 'unavailable');
  assert.match(snapshot.notes[0], /not a zero balance/);
});

test('a configured HBAR conversion subtracts gas once', () => {
  const snapshot = baseSnapshot({ conversion: { usdcRawPerHbar: 300000n, source: 'test conversion', at: '2026-12-04T21:30:00.000Z' } });
  assert.equal(snapshot.net.status, 'converted');
  const gasUsdc = (159033672n * 300000n) / 100_000_000n;
  assert.equal(snapshot.net.gasUsdcRaw, gasUsdc.toString());
  assert.equal(BigInt(snapshot.net.netRaw), BigInt(snapshot.valuation.differenceRaw) - gasUsdc);
  assert.notEqual(BigInt(snapshot.net.netRaw), BigInt(snapshot.valuation.differenceRaw) - gasUsdc * 2n);
});
