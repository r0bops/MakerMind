import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatPrice, parsePrice, priceForSqrt, priceWithinBps, sqrtPriceFor } from '../pool-price.mjs';

test('the same depeg quote is preserved in either pool token order', () => {
  const target = parsePrice('0.90590000');
  assert.equal(formatPrice(target), '0.90590000');
  for (const baseIsToken0 of [true, false]) {
    const observed = priceForSqrt(sqrtPriceFor(target, baseIsToken0), baseIsToken0);
    assert.ok(observed >= target - 1n && observed <= target + 1n);
  }
});

test('maximum relative tracking tolerance is enforced without rounding down the error', () => {
  const target = parsePrice('1');
  assert.ok(priceWithinBps(target + 50_000n, target, 5n));
  assert.ok(!priceWithinBps(target + 50_001n, target, 5n));
  assert.throws(() => parsePrice('0'), /positive/);
});
