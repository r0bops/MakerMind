import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatHbar, MAX_FEE_PER_GAS_WEI, preflightHederaSigning, requiredHbar } from '../hedera-fee.mjs';

const signer = '0xb91096fb0bd1ebcc9c11290cbad317956e38e889';
const gasPrice = 0x1d65161e800n;
const gas = 2_600_000n;
const deadline = 1_800_000_000n;
const head = 1_799_999_000n;

function preflight(overrides = {}) {
  return preflightHederaSigning({
    chainId: '0x128', accounts: [signer], address: signer, expectedSigner: signer,
    gas, gasPrice, value: 0n, balance: 10n * 10n ** 18n, deadline, headTimestamp: head, ...overrides,
  });
}

test('a fresh gas price and sufficient HBAR produce the exact MetaMask fee fields', () => {
  const result = preflight();
  assert.equal(result.maxFeePerGas, `0x${gasPrice.toString(16)}`);
  assert.equal(result.maxPriorityFeePerGas, '0x0');
  assert.equal(result.gas, `0x${gas.toString(16)}`);
  assert.equal(result.value, '0x0');
  assert.equal(result.requiredWei, gas * gasPrice);
  assert.equal(requiredHbar({ gas, gasPrice, value: 77n }).requiredWei, gas * gasPrice + 77n);
});

test('a wrong chain, changed account or wrong signer is refused before signing', () => {
  assert.throws(() => preflight({ chainId: '0x1' }), /Hedera testnet/);
  assert.throws(() => preflight({ accounts: ['0x' + '2'.repeat(40)] }), /account changed/);
  assert.throws(() => preflight({ expectedSigner: '0x' + '3'.repeat(40) }), /indicated signer/);
});

test('low HBAR, an unusable fee and an over-cap fee are actionable failures', () => {
  assert.throws(() => preflight({ balance: 1n }), /has 0.000000000000000001 HBAR.*requires up to/);
  assert.throws(() => preflight({ gasPrice: 0n }), /usable gas price/);
  assert.throws(() => preflight({ gasPrice: MAX_FEE_PER_GAS_WEI + 1n }), /demo cap/);
});

test('an expired or too-short quote deadline is refused', () => {
  assert.throws(() => preflight({ deadline: head - 1n }), /expired/);
  assert.throws(() => preflight({ deadline: head + 5n }), /too close/);
  assert.throws(() => preflight({ deadline, headTimestamp: null }), /latest Hedera block/);
});

test('HBAR formatting keeps tiny fees readable', () => {
  assert.equal(formatHbar(10n ** 18n), '1.0');
  assert.equal(formatHbar(1n), '0.000000000000000001');
  assert.equal(formatHbar(gas * gasPrice), '5.252')
});
