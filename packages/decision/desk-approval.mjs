import { Interface, getAddress } from 'ethers';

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

async function json(url) {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Hedera Mirror Node returned HTTP ${response.status}`);
  return response.json();
}

// Verify the owner's numbered approval against the exact decision terms, not a
// chat phrase and not a generic wallet connection.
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
  if (getAddress(receipt.from) !== getAddress(owner.evm_address)) throw new Error('Owner approval signer does not match the verified owner');
  if (String(receipt.function_parameters).toLowerCase() !== approvalCalldata(decision).toLowerCase()) {
    throw new Error('Owner approval calldata does not match the decision terms');
  }
  return { verified: true, transactionId, hash: receipt.hash, from: receipt.from, to: receipt.to,
    block: receipt.block_number ?? null, timestamp: receipt.timestamp ?? null, termsHash: decision.termsHash };
}
