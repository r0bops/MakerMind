// Browser signing preflight for Hedera testnet.
//
// MetaMask signs an EVM transaction with the fee fields supplied by the page. A
// page that only supplies a gas limit can fail opaquely when the wallet has too
// little HBAR, when the relay rejects the transaction, or when the quote has
// expired. This module keeps the decision pure so the same checks are used by
// the funding and trader flows and can be tested without a browser.
export const HEDERA_TESTNET_CHAIN_ID = 296n;

// The testnet relay currently quotes about 2e12 wei per gas. The cap leaves room
// for relay changes while preventing an accidental huge fee from being signed.
export const MAX_FEE_PER_GAS_WEI = 20_000_000_000_000n;

export const MIN_SIGNING_WINDOW_SECONDS = 15n;

const HEX = /^0x[\da-f]+$/i;
const assert = (condition, message) => { if (!condition) throw new Error(message); };

export function toBigInt(value, name = 'value') {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && (/^\d+$/.test(value) || HEX.test(value))) return BigInt(value);
  throw new Error(`${name} is not an integer quantity`);
}

export function requiredHbar({ gas, gasPrice, value = 0n }) {
  const gasUnits = toBigInt(gas, 'gas');
  const price = toBigInt(gasPrice, 'gasPrice');
  const payable = toBigInt(value, 'value');
  assert(gasUnits > 0n, 'The transaction has no gas limit.');
  assert(price > 0n, 'Hedera did not return a usable gas price. Try again.');
  return { gasUnits, price, payable, requiredWei: gasUnits * price + payable };
}

function sameAddress(left, right) {
  return typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase();
}

export function preflightHederaSigning({
  chainId, accounts, address, expectedSigner, gas, gasPrice, value = 0n, balance,
  deadline, headTimestamp, maxFeePerGas = MAX_FEE_PER_GAS_WEI, minSigningWindowSeconds = MIN_SIGNING_WINDOW_SECONDS,
}) {
  assert(toBigInt(chainId, 'chainId') === HEDERA_TESTNET_CHAIN_ID, 'Select Hedera testnet (296) before signing.');
  assert(Array.isArray(accounts) && accounts.length > 0, 'The wallet returned no selected account.');
  assert(sameAddress(accounts[0], address), 'The selected wallet account changed. Reconnect before signing.');
  assert(sameAddress(address, expectedSigner), 'Select the indicated signer on Hedera testnet before continuing.');

  const fee = requiredHbar({ gas, gasPrice, value });
  const cap = toBigInt(maxFeePerGas, 'maxFeePerGas');
  assert(fee.price <= cap, `Hedera's fresh fee quote is above the ${cap} wei/gas demo cap. Try again later.`);

  const walletBalance = toBigInt(balance, 'balance');
  assert(walletBalance >= fee.requiredWei,
    `The signing wallet has ${formatHbar(walletBalance)} HBAR. This action requires up to ${formatHbar(fee.requiredWei)} HBAR at the current gas price.`);

  if (deadline != null) {
    assert(headTimestamp != null, 'The latest Hedera block is unavailable. Refresh the quote before signing.');
    const expiresAt = toBigInt(deadline, 'deadline');
    const headAt = toBigInt(headTimestamp, 'headTimestamp');
    assert(expiresAt > headAt, 'The transaction quote has expired. Refresh it before signing.');
    assert(expiresAt > headAt + toBigInt(minSigningWindowSeconds, 'minSigningWindowSeconds'),
      'The quote deadline is too close to the current Hedera block. Refresh the quote before signing.');
  }

  return {
    maxFeePerGas: `0x${fee.price.toString(16)}`,
    maxPriorityFeePerGas: '0x0',
    gas: `0x${fee.gasUnits.toString(16)}`,
    value: `0x${fee.payable.toString(16)}`,
    requiredWei: fee.requiredWei,
    balanceWei: walletBalance,
  };
}

export function formatHbar(wei) {
  const value = toBigInt(wei, 'wei');
  const scale = 10n ** 18n;
  const whole = value / scale;
  const fraction = (value % scale).toString().padStart(18, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : `${whole}.0`;
}
