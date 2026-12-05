import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Q128, UINT256, feeGrowthInside, positionAmountsAt, sqrtRatioAtTick, wrapUint256 } from '../uniswap-math.mjs';
import { sdkMintCalldata, sdkPositionAmounts, sdkPositionFees, sdkSqrtRatioAtTick, sdkV3Position } from '../uniswap-sdk.mjs';
import { AbiCoder, Interface } from 'ethers';
import { buildRobinhoodSnapshot } from '../robinhood-position.mjs';
import { preflightUniswapLiquidity, prepareUniswapMint, robinhoodPool } from '../uniswap-v4-position.mjs';

const read = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const { terms } = read('robinhood-uniswap-mint.json');
const recorded = read('robinhood-uniswap-mint-input.json');

// The encoding the desk used before it moved to the SDK, kept here as an
// independent reference: MINT_POSITION (0x02) then SETTLE_PAIR (0x0d).
function handEncodedMint({ owner, tickLower, tickUpper, liquidity, caps, deadline }) {
  const abi = AbiCoder.defaultAbiCoder();
  const [currency0, currency1] = robinhoodPool.key;
  const mint = abi.encode(['(address,address,uint24,int24,address)', 'int24', 'int24', 'uint256', 'uint128', 'uint128', 'address', 'bytes'],
    [robinhoodPool.key, tickLower, tickUpper, liquidity, ...caps, owner, '0x']);
  const settle = abi.encode(['address', 'address'], [currency0, currency1]);
  return new Interface(['function modifyLiquidities(bytes unlockData,uint256 deadline) payable'])
    .encodeFunctionData('modifyLiquidities', [abi.encode(['bytes', 'bytes[]'], ['0x020d', [mint, settle]]), deadline]);
}

test('the execution path builds the mint with the v4 SDK and matches the hand encoding', () => {
  const prepared = prepareUniswapMint(terms);
  assert.equal(prepared.mint.to, robinhoodPool.manager);
  assert.equal(prepared.mint.data.toLowerCase(), handEncodedMint(terms).toLowerCase());
  assert.equal(prepared.mint.data.toLowerCase(),
    sdkMintCalldata({ chainId: robinhoodPool.chainId, key: robinhoodPool.key, decimals: robinhoodPool.decimals, ...terms }).toLowerCase());
  assert.equal(prepared.approvals.length, 4);
});

test('the execution path reproduces the calldata of the real mint of NFT 1103185', () => {
  assert.equal(prepareUniswapMint(terms).mint.data.toLowerCase(), recorded.input.toLowerCase());
});

test('the v4 SDK reproduces the calldata of the real mint of NFT 1103185', () => {
  const sdk = sdkMintCalldata({ chainId: robinhoodPool.chainId, key: robinhoodPool.key, decimals: [6, 18], ...terms });
  assert.equal(recorded.to.toLowerCase(), robinhoodPool.manager);
  assert.equal(sdk.toLowerCase(), recorded.input.toLowerCase());
});

test('a different amount or range changes the SDK encoding', () => {
  const base = { chainId: robinhoodPool.chainId, key: robinhoodPool.key, decimals: [6, 18], ...terms };
  assert.notEqual(sdkMintCalldata({ ...base, liquidity: '1' }).toLowerCase(), recorded.input.toLowerCase());
  assert.notEqual(sdkMintCalldata({ ...base, tickUpper: terms.tickUpper + 60 }).toLowerCase(), recorded.input.toLowerCase());
});

test('our tick maths matches the v3 SDK across the whole tick range', () => {
  for (const tick of [-887272, -887271, -1, 0, 1, 600, 887271, 887272]) {
    assert.equal(sqrtRatioAtTick(tick), sdkSqrtRatioAtTick(tick), `tick ${tick}`);
  }
  for (let tick = -887272; tick <= 887272; tick += 997) assert.equal(sqrtRatioAtTick(tick), sdkSqrtRatioAtTick(tick), `tick ${tick}`);
});

test('our position amounts match the v3 SDK below, inside and above the range', () => {
  for (const [liquidity, lower, upper] of [[terms.liquidity, terms.tickLower, terms.tickUpper], ['169187499', -600, 600],
    ['978432938475734', 226800, 226860]]) {
    for (let tick = lower - 180; tick <= upper + 180; tick += 20) {
      for (const roundUp of [false, true]) {
        const mine = positionAmountsAt(liquidity, sqrtRatioAtTick(tick), lower, upper, { roundUp });
        const sdk = sdkPositionAmounts(liquidity, sqrtRatioAtTick(tick), lower, upper, { roundUp });
        assert.deepEqual([mine.amount0, mine.amount1], [sdk.amount0, sdk.amount1], `tick ${tick} roundUp ${roundUp}`);
      }
    }
  }
});

test('both funded position reports use the observed tick at exact price boundaries', () => {
  const tickLower = -60, tickUpper = 60, liquidity = 1000000n;
  const currencies = [['0x0000000000000000000000000000000000000001', 6], ['0x0000000000000000000000000000000000000002', 18]];
  for (const [boundary, currentTick, active] of [[-60, -61, false], [-60, -60, true], [60, 59, true], [60, 60, false]]) {
    const sqrtPrice = sqrtRatioAtTick(boundary);
    const v3 = sdkV3Position({ chainId: 11155111, currencies, fee: 500, sqrtPrice, currentTick, liquidity, poolLiquidity: 1000000n, tickLower, tickUpper });
    const raw = positionAmountsAt(liquidity, sqrtPrice, tickLower, tickUpper);
    assert.deepEqual(v3, { amount0: raw.amount0, amount1: raw.amount1, inRange: active });
    const slot0 = sqrtPrice | (BigInt.asUintN(24, BigInt(currentTick)) << 160n);
    const snapshot = buildRobinhoodSnapshot({ block: { number: 1n, hash: '0x1', timestamp: 1n }, slot0, tickLower, tickUpper, liquidity });
    assert.equal(snapshot.position.inRange, active);
  }
});

test('SDK fee accounting matches uint256 wrapping and integer rounding across the range', () => {
  const state = { global0: Q128 * 14n, global1: 20n, lowerOutside0: Q128, lowerOutside1: 21n,
    upperOutside0: Q128 * 2n, upperOutside1: 3n, positionLast0: UINT256 - Q128, positionLast1: UINT256 - 11n };
  const liquidity = 10001n;
  for (const tick of [-61, -60, 0, 59, 60, 61]) {
    const args = { tick, tickLower: -60, tickUpper: 60 };
    const inside = feeGrowthInside({ ...args, ...state });
    const fees = sdkPositionFees({ ...args, liquidity, feeState: state });
    assert.deepEqual(fees, { ...inside, amount0: wrapUint256(inside.inside0 - state.positionLast0) * liquidity / Q128,
      amount1: wrapUint256(inside.inside1 - state.positionLast1) * liquidity / Q128 });
  }
});

test('action preflight rejects invalid limits, liquidity and recipient before reading the network', async () => {
  const action = { owner: terms.owner, action: 'increase', tokenId: '1103185', liquidity: '10', limits: ['3','4'], deadline: terms.deadline };
  const unusedRpc = () => assert.fail('Invalid terms must be rejected before RPC');
  for (const [change, reason] of [
    [{ recipient: '0x0000000000000000000000000000000000000003' }, /Recipient must be the NFT owner/],
    [{ tokenId: -1 }, /unsigned integer/],
    [{ deadline: 0 }, /Invalid deadline/],
    [{ action: 'burn' }, /Unsupported liquidity action/],
    [{ action: 'collect' }, /Fee collection requires zero/],
    [{ liquidity: '0' }, /must be positive/],
    [{ limits: ['3'] }, /two raw token limits/],
    [{ limits: ['0', '0'] }, /must be positive/],
    [{ limits: [String(1n << 128n), '4'] }, /unsigned integer/],
  ]) await assert.rejects(preflightUniswapLiquidity(unusedRpc, { ...action, ...change }), reason);
});
