import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Interface } from 'ethers';
import { readRobinhoodNftCustody, robinhoodPool } from '../uniswap-v4-position.mjs';
import {
  Q128, ROBINHOOD_OPENING, ROBINHOOD_POSITION, buildRobinhoodSnapshot, computeFees,
  decodePositionInfo, decodeSlot0, feeGrowthInside, formatRaw, positionAmountsAt, positionKeyFor,
  positionSlotFor, readRobinhoodPositionCached, sqrtRatioAtTick, tslaPerUsdgScaled, unavailableSnapshot,
  usdgPerTslaScaled, valueUsdgRaw,
} from '../robinhood-position.mjs';

// The slot0 sqrt price at the finalized mint, read from PoolManager at block 161016101.
const OPENING_SQRT = 6834462168473891761293881326696142n;
const OPENING_TICK = 227314;
const OPENING_POOL_LIQUIDITY = 5168512057572n;
const BLOCK = { number: 161016101n, hash: ROBINHOOD_OPENING.blockHash, timestamp: 1796412103n };

const packSlot0 = (sqrtPriceX96, tick, lpFee = 3000) =>
  BigInt(sqrtPriceX96) | (BigInt(tick) << 160n) | (BigInt(lpFee) << 208n);

const zeroFeeState = {
  global0: 3877466776582957823015944703398n,
  global1: 37436300133835537349561349411122071235393n,
  lowerOutside0: 3877466776582957823015944703398n,
  lowerOutside1: 37436300133835537349561349411122071235393n,
  upperOutside0: 0n,
  upperOutside1: 0n,
  positionLast0: 0n,
  positionLast1: 0n,
};

const gas = {
  status: 'complete',
  wei: 9897400000000n,
  transactions: [
    { hash: '0x' + '1'.repeat(64), label: 'Approve USDG for Permit2', gasUsed: 114807n, effectiveGasPrice: 10000000n, feeWei: 1148070000000n },
    { hash: ROBINHOOD_OPENING.hash, label: 'Mint NFT 1103185', gasUsed: 508740n, effectiveGasPrice: 10000000n, feeWei: 5087400000000n },
  ],
};

const baseSnapshot = (overrides = {}) => buildRobinhoodSnapshot({
  now: Date.UTC(2026, 11, 4, 18, 0, 0), readAt: Date.UTC(2026, 11, 4, 18, 0, 0),
  block: BLOCK, chainId: 46630n, owner: ROBINHOOD_POSITION.owner,
  tickLower: ROBINHOOD_OPENING.tickLower, tickUpper: ROBINHOOD_OPENING.tickUpper,
  liquidity: ROBINHOOD_OPENING.liquidity, slot0: packSlot0(OPENING_SQRT, OPENING_TICK),
  poolLiquidity: OPENING_POOL_LIQUIDITY, feeState: zeroFeeState, gas,
  wallet: { usdgRaw: 99997661n, tslaRaw: 4999984000000001869n },
  ...overrides,
});

test('position amounts cover below-range, in-range and the upper bound in USDG/TSLA order', () => {
  const lower = sqrtRatioAtTick(ROBINHOOD_OPENING.tickLower);
  const upper = sqrtRatioAtTick(ROBINHOOD_OPENING.tickUpper);
  const liquidity = ROBINHOOD_OPENING.liquidity;

  const below = positionAmountsAt(liquidity, lower - 1n, ROBINHOOD_OPENING.tickLower, ROBINHOOD_OPENING.tickUpper);
  assert.equal(below.status, 'below');
  assert.ok(below.amount0 > 0n);
  assert.equal(below.amount1, 0n);

  const inside = positionAmountsAt(liquidity, OPENING_SQRT, ROBINHOOD_OPENING.tickLower, ROBINHOOD_OPENING.tickUpper);
  assert.equal(inside.status, 'in');
  assert.ok(inside.amount0 > 0n && inside.amount1 > 0n);

  const atUpper = positionAmountsAt(liquidity, upper, ROBINHOOD_OPENING.tickLower, ROBINHOOD_OPENING.tickUpper);
  assert.equal(atUpper.status, 'upper-bound');
  assert.equal(atUpper.amount0, 0n);
  assert.ok(atUpper.amount1 > 0n);

  const above = positionAmountsAt(liquidity, upper + 1n, ROBINHOOD_OPENING.tickLower, ROBINHOOD_OPENING.tickUpper);
  assert.equal(above.status, 'above');
  assert.equal(above.amount0, 0n);
  assert.equal(above.amount1, atUpper.amount1);
});

test('rounding up reproduces the actual mint deposit, not the approval caps', () => {
  const up = positionAmountsAt(ROBINHOOD_OPENING.liquidity, OPENING_SQRT,
    ROBINHOOD_OPENING.tickLower, ROBINHOOD_OPENING.tickUpper, { roundUp: true });
  const down = positionAmountsAt(ROBINHOOD_OPENING.liquidity, OPENING_SQRT,
    ROBINHOOD_OPENING.tickLower, ROBINHOOD_OPENING.tickUpper);
  assert.equal(up.amount0, 2339n);
  assert.equal(up.amount1, 15999999998131n);
  assert.equal(up.amount0, ROBINHOOD_OPENING.usdgRaw);
  assert.equal(up.amount1, ROBINHOOD_OPENING.tslaRaw);
  assert.equal(down.amount0, 2338n);
  assert.equal(down.amount1, 15999999998130n);
  assert.notEqual(ROBINHOOD_OPENING.usdgRaw, 10000n);
  assert.notEqual(ROBINHOOD_OPENING.tslaRaw, 32000000000000n);

  const snapshot = baseSnapshot();
  assert.equal(snapshot.valuation.openingHold.usdgRaw, '2339');
  assert.equal(snapshot.valuation.openingHold.tslaRaw, '15999999998131');
  assert.notEqual(snapshot.valuation.holdRaw, '0');
});

test('the 6/18 decimal token order gives a USDG-per-TSLA price and a USDG valuation', () => {
  assert.equal(ROBINHOOD_POSITION.key[0].toLowerCase(), '0x7e955252e15c84f5768b83c41a71f9eba181802f');
  assert.equal(ROBINHOOD_POSITION.key[1].toLowerCase(), '0xc9f9c86933092bbbfff3ccb4b105a4a94bf3bd4e');
  const price = usdgPerTslaScaled(OPENING_SQRT);
  const inverse = tslaPerUsdgScaled(OPENING_SQRT);
  assert.ok(price > 134n * 10n ** 18n && price < 135n * 10n ** 18n, `unexpected USDG/TSLA price ${price}`);
  assert.ok(inverse < 10n ** 16n, `unexpected TSLA/USDG price ${inverse}`);
  assert.equal(valueUsdgRaw({ tslaRaw: 10n ** 18n, sqrtPriceX96: OPENING_SQRT }), 134384902n);
  assert.equal(valueUsdgRaw({ usdgRaw: 2339n, tslaRaw: ROBINHOOD_OPENING.tslaRaw, sqrtPriceX96: OPENING_SQRT }), 4489n);
});

test('a proved zero fee is a genuine zero, not an unavailable read', () => {
  const fees = computeFees({ liquidity: ROBINHOOD_OPENING.liquidity, tick: OPENING_TICK,
    tickLower: ROBINHOOD_OPENING.tickLower, tickUpper: ROBINHOOD_OPENING.tickUpper, feeState: zeroFeeState });
  assert.equal(fees.status, 'zero');
  assert.equal(fees.amount0, 0n);
  assert.equal(fees.amount1, 0n);
  const snapshot = baseSnapshot();
  assert.equal(snapshot.fees.status, 'zero');
  assert.equal(snapshot.fees.usdg.raw, '0');
  assert.equal(snapshot.fees.tsla.raw, '0');
  assert.equal(snapshot.valuation.differenceRaw, '0');
});

test('an unavailable fee read leaves P&L unavailable instead of manufacturing zero', () => {
  const snapshot = baseSnapshot({ feeState: null, feeError: new Error('fee growth slot unavailable') });
  assert.equal(snapshot.status, 'live');
  assert.equal(snapshot.fees.status, 'unavailable');
  assert.equal(snapshot.fees.usdg, null);
  assert.equal(snapshot.valuation.status, 'fees-unavailable');
  assert.equal(snapshot.valuation.lpFeesRaw, null);
  assert.equal(snapshot.valuation.lpTotalRaw, null);
  assert.equal(snapshot.valuation.differenceRaw, null);
  assert.ok(snapshot.valuation.lpPrincipalRaw !== '0');
});

test('fees, principal and gas enter the comparison exactly once', () => {
  const feeState = { ...zeroFeeState, global0: Q128, lowerOutside0: 0n, lowerOutside1: 0n,
    global1: 0n, upperOutside1: 0n };
  const snapshot = baseSnapshot({ liquidity: 1000n, feeState });
  const principal = BigInt(snapshot.valuation.lpPrincipalRaw);
  const fees = BigInt(snapshot.valuation.lpFeesRaw);
  const hold = BigInt(snapshot.valuation.holdRaw);
  assert.equal(fees, 1000n);
  assert.equal(BigInt(snapshot.valuation.differenceRaw), principal + fees - hold);
  assert.notEqual(BigInt(snapshot.valuation.differenceRaw), principal + fees * 2n - hold);

  const converted = baseSnapshot({ liquidity: 1000n, feeState,
    conversion: { usdgRawPerEth: 1000000n, source: 'test conversion', at: '2026-12-04T18:00:00.000Z' } });
  assert.equal(converted.costs.native.wei, '9897400000000');
  assert.equal(converted.net.status, 'converted');
  const gross = BigInt(converted.valuation.differenceRaw);
  const gasInUsdg = 9n; // floor(9,897,400,000,000 wei * 1,000,000 raw USDG/ETH / 1e18)
  assert.equal(BigInt(converted.net.netRaw), gross - gasInUsdg);
  assert.notEqual(BigInt(converted.net.netRaw), gross - gasInUsdg * 2n);
});

test('position key and slot use the NFT token id as salt', () => {
  const key = positionKeyFor({ tickLower: ROBINHOOD_OPENING.tickLower, tickUpper: ROBINHOOD_OPENING.tickUpper,
    tokenId: ROBINHOOD_OPENING.tokenId });
  assert.match(key, /^0x[0-9a-f]{64}$/);
  assert.equal(key, '0xb03304109994b82380827479478f4dad4b9369936c4a067b3e0c407199909f12');
  assert.equal(positionSlotFor(ROBINHOOD_POSITION.poolId, key).toString(),
    '96412116070398635224613901301107371846086650353575053922247250621543252993495');
});

test('slot0 and packed position info decode with signed ticks', () => {
  const slot = decodeSlot0(packSlot0(OPENING_SQRT, OPENING_TICK, 3000));
  assert.equal(slot.sqrtPriceX96, OPENING_SQRT);
  assert.equal(slot.tick, OPENING_TICK);
  assert.equal(slot.lpFee, 3000);
  const info = decodePositionInfo(BigInt('0x38f88da1f16ec1ddafcb2be5b3a0ee82ea9944da87a009e9b5037a640375b400'));
  assert.equal(info.tickLower, ROBINHOOD_OPENING.tickLower);
  assert.equal(info.tickUpper, ROBINHOOD_OPENING.tickUpper);
  assert.equal(info.hasSubscriber, false);
});

test('a stale cache keeps the original read time, block and values', async () => {
  const original = baseSnapshot();
  const store = { at: Date.UTC(2026, 11, 4, 18, 0, 0), snapshot: original };
  const later = Date.UTC(2026, 11, 4, 18, 5, 0);
  const cached = await readRobinhoodPositionCached({ store, now: later, maxAgeMs: 0,
    read: async () => { throw new Error('RPC unavailable'); } });
  assert.equal(cached.status, 'cached');
  assert.equal(cached.stale, true);
  assert.equal(cached.source, 'cache');
  assert.equal(cached.readAt, original.readAt);
  assert.equal(cached.asOf.block, original.asOf.block);
  assert.equal(cached.servedAt, new Date(later).toISOString());
  assert.equal(cached.valuation.differenceRaw, original.valuation.differenceRaw);
  assert.match(cached.error, /RPC unavailable/);
});

test('an unavailable read has no timestamp or valuation to mistake for zero', async () => {
  const cached = await readRobinhoodPositionCached({ store: { at: 0, snapshot: null },
    now: Date.UTC(2026, 11, 4, 18, 5, 0), maxAgeMs: 0,
    read: async () => { throw new Error('connect ECONNREFUSED'); } });
  assert.equal(cached.status, 'unavailable');
  assert.equal(cached.readAt, null);
  assert.equal(cached.asOf, null);
  assert.equal(cached.valuation, null);
  assert.equal(cached.amounts, null);
  assert.equal(cached.fees.status, 'unavailable');
  assert.match(cached.notes[0], /not a zero balance/);
});

test('a successful empty position is distinct from an unavailable read', () => {
  const snapshot = baseSnapshot({ liquidity: 0n });
  assert.equal(snapshot.status, 'empty');
  assert.equal(snapshot.amounts.status, 'zero');
  assert.equal(snapshot.amounts.usdg.raw, '0');
  assert.equal(snapshot.amounts.tsla.raw, '0');
  assert.equal(snapshot.fees.status, 'empty');
  assert.equal(snapshot.valuation, null);
  assert.ok(snapshot.asOf.block);
  assert.notEqual(snapshot.status, unavailableSnapshot('down', Date.now()).status);
});

test('the snapshot states whether liquidity and ticks still match the opening', () => {
  const same = baseSnapshot();
  assert.equal(same.position.liquidityMatchesOpening, true);
  assert.equal(same.position.ticksMatchOpening, true);
  assert.equal(same.position.flowsReconciled, true);
  assert.match(same.notes.at(-1), /no collection or liquidity update/);
  const changed = baseSnapshot({ liquidity: 123n });
  assert.equal(changed.position.liquidityMatchesOpening, false);
  assert.equal(changed.position.flowsReconciled, false);
  assert.match(changed.notes.at(-1), /external flows are outside/);
});

test('fee growth outside the range wraps like the v4 uint256 arithmetic', () => {
  const inside = feeGrowthInside({ tick: 100, tickLower: 50, tickUpper: 150,
    global0: 10n, global1: 20n, lowerOutside0: 2n, lowerOutside1: 3n,
    upperOutside0: 4n, upperOutside1: 5n });
  assert.equal(inside.inside0, 4n);
  assert.equal(inside.inside1, 12n);
  const wrapped = feeGrowthInside({ tick: 40, tickLower: 50, tickUpper: 150,
    global0: 10n, global1: 20n, lowerOutside0: 12n, lowerOutside1: 25n,
    upperOutside0: 4n, upperOutside1: 5n });
  assert.equal(wrapped.inside0, 8n);
  assert.equal(wrapped.inside1, 20n);
});

test('decimal formatting keeps 18-decimal precision without floating point', () => {
  assert.equal(formatRaw(15999999998131n, 18), '0.000015999999998131');
  assert.equal(formatRaw(2339n, 6), '0.002339');
  assert.equal(formatRaw(9897400000000n, 18, { trim: false }), '0.000009897400000000');
});

test('the historical NFT reports its own wallet and block independently of the funded LP', async () => {
  const abi = new Interface(['function ownerOf(uint256) view returns(address)', 'function getPositionLiquidity(uint256) view returns(uint128)']);
  const head = { number: '0x12', hash: '0x' + '1'.repeat(64), timestamp: '0x123' };
  const owner = '0x' + '2'.repeat(40);
  const rpc = async (method, params) => {
    if (method === 'eth_chainId') return '0xb626';
    if (method === 'eth_getBlockByNumber') return head;
    assert.equal(method, 'eth_call');
    const [{ to, data }, block] = params;
    assert.equal(to, robinhoodPool.manager);
    assert.equal(block, head.number);
    const parsed = abi.parseTransaction({ data });
    assert.equal(parsed.args[0], 1102981n);
    return abi.encodeFunctionResult(parsed.name, [parsed.name === 'ownerOf' ? owner : 42n]);
  };
  const report = await readRobinhoodNftCustody(1102981n, rpc);
  assert.equal(report.owner, owner);
  assert.equal(report.liquidity, '42');
  assert.equal(report.observedAt, new Date(291000).toISOString());
  await assert.rejects(readRobinhoodNftCustody(1102981n, (m, p) => m === 'eth_chainId' ? '0x1237' : rpc(m, p)), /testnet block/);
  await assert.rejects(readRobinhoodNftCustody(1102981n, (m, p) => m === 'eth_getBlockByNumber' && p[0] === head.number
    ? { ...head, hash: '0x' + '3'.repeat(64) } : rpc(m,p)), /block changed/);
});
