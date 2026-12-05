import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { positionAmountsAt, sqrtRatioAtTick } from '../uniswap-math.mjs';
import { sdkMintCalldata, sdkPositionAmounts, sdkSqrtRatioAtTick } from '../uniswap-sdk.mjs';
import { prepareUniswapMint, robinhoodPool } from '../uniswap-v4-position.mjs';

const read = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const { terms } = read('robinhood-uniswap-mint.json');
const recorded = read('robinhood-uniswap-mint-input.json');

test('the v4 SDK encodes the same mint we encode by hand', () => {
  const sdk = sdkMintCalldata({ chainId: robinhoodPool.chainId, key: robinhoodPool.key, decimals: [6, 18], ...terms });
  assert.equal(sdk.toLowerCase(), prepareUniswapMint(terms).mint.data.toLowerCase());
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
