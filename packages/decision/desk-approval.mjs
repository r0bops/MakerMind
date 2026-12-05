import { AbiCoder, Interface, ZeroHash, getAddress, keccak256, verifyMessage } from 'ethers';

import { rejectionMessage } from './desk-authorization.mjs';
import { REDUCTION_ABI } from './desk-recovery.mjs';

const ACCOUNT = /^0\.0\.[1-9]\d*$/;
const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const HASH = /^0x[a-f0-9]{64}$/i;
const NATIVE = /^0\.0\.\d+@\d{10}\.\d{9}$/;
const abi = new Interface([
  'function approveReduction(uint256 nonce,(uint256 serial,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline) terms)',
]);
const nativeId = (id) => id.replace('@', '-').replace(/\.(\d{9})$/, '-$1');

export function approvalCalldata(decision) {
  return abi.encodeFunctionData('approveReduction', [BigInt(decision.terms.nonce), {
    serial: BigInt(decision.terms.serial), liquidity: BigInt(decision.terms.liquidity),
    amount0Min: BigInt(decision.terms.amount0Min), amount1Min: BigInt(decision.terms.amount1Min),
    deadline: BigInt(decision.terms.deadline),
  }]);
}

export function assertActiveReductionApproval(decision, { address, nonce, approved }) {
  const terms = decision.terms;
  if (BigInt(terms.nonce) !== nonce) throw new Error('The decision nonce does not match the current vault reduction nonce');
  const { inputs, selector } = REDUCTION_ABI.getFunction('executeReduction');
  const expected = keccak256(AbiCoder.defaultAbiCoder().encode(
    ['uint256', 'address', 'bytes4', ...inputs], [296, address, selector, terms.nonce, terms],
  ));
  if (approved === ZeroHash || approved.toLowerCase() !== expected) {
    throw new Error('Owner approval is not active for the exact terms');
  }
}

async function json(url) {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Hedera Mirror Node returned HTTP ${response.status}`);
  return response.json();
}

export async function verifyOwnerRejection({ decision, signature }, query = json) {
  if (decision.network !== 'hedera:testnet' || !ACCOUNT.test(decision.owner) ||
      !/^0x[0-9a-f]{130}$/i.test(signature ?? '')) throw new Error('A signed owner rejection is required');
  const account = await query(`${MIRROR}/accounts/${decision.owner}`);
  if (account.deleted || account.account !== decision.owner ||
      getAddress(account.evm_address) !== verifyMessage(rejectionMessage(decision), signature)) {
    throw new Error('Rejection signer does not match the verified owner');
  }
}

// Verify the numbered approval against the successful Hedera contract call.
export async function verifyOwnerApproval({ decision, transactionId }) {
  if (decision.network !== 'hedera:testnet') throw new Error('Owner approval is only supported on Hedera testnet');
  if (!HASH.test(transactionId) && !NATIVE.test(transactionId)) throw new Error('Invalid owner approval transaction ID');
  const [vault, owner, receipt] = await Promise.all([
    json(`${MIRROR}/contracts/${decision.vault}`),
    json(`${MIRROR}/accounts/${decision.owner}`),
    json(`${MIRROR}/contracts/results/${nativeId(transactionId)}`),
  ]);
  if (receipt.result !== 'SUCCESS') throw new Error(`Owner approval ended ${receipt.result}`);
  if (getAddress(receipt.to) !== getAddress(vault.evm_address)) throw new Error('Owner approval was not sent to the selected vault');
  if (!ACCOUNT.test(decision.owner) || owner.deleted || (owner.account && owner.account !== decision.owner)) {
    throw new Error('Owner account could not be verified');
  }
  const longZero = getAddress('0x' + BigInt(decision.owner.split('.')[2]).toString(16).padStart(40, '0'));
  const sender = getAddress(receipt.from);
  if (sender !== longZero && (!owner.evm_address || sender !== getAddress(owner.evm_address))) {
    throw new Error('Owner approval signer does not match the verified owner');
  }
  if (String(receipt.function_parameters).toLowerCase() !== approvalCalldata(decision).toLowerCase()) {
    throw new Error('Owner approval calldata does not match the decision terms');
  }
  return { verified: true, transactionId, hash: receipt.hash, from: receipt.from, to: receipt.to,
    block: receipt.block_number ?? null, timestamp: receipt.timestamp ?? null, termsHash: decision.termsHash };
}
