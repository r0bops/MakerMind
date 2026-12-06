import { getAddress } from 'ethers';
import { journalSignedBridge, readBridgeSubmission } from './exposure-budget.mjs';
import { LAYERZERO_TESTNETS, prepareBridgeAction } from './layerzero-bridge.mjs';

async function hederaOwnerAddress(owner) {
  const response = await fetch(`https://testnet.mirrornode.hedera.com/api/v1/accounts/${owner}`,
    { redirect: 'error', signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error(`Hedera exposure owner lookup returned HTTP ${response.status}`);
  const account = await response.json();
  if (account.account !== owner) throw new Error('Hedera owner lookup returned a different account');
  return account.evm_address;
}

const address = (value) => getAddress(value).toLowerCase();

export async function submitBridgeTransfer(pool, { job, wallet, loadWallet, sourceRpc, destinationRpc, resolveOwner = hederaOwnerAddress }) {
  const { owner, id, valuation, plan } = job;
  if (typeof id !== 'string' || !id || typeof valuation !== 'string' || !valuation ||
      !LAYERZERO_TESTNETS[plan?.sourceEid] || !LAYERZERO_TESTNETS[plan?.terms?.destination]) {
    throw new Error('Provide a bridge action ID, valuation and testnet transfer plan');
  }
  let entry = await readBridgeSubmission(pool, job);
  if (!entry) {
    const signer = wallet ?? await loadWallet?.();
    if (!signer) throw new Error('A restricted executor wallet is required to sign a new bridge transfer');
    const sender = address(signer.address);
    const prepared = await prepareBridgeAction({ plan, sourceRpc, destinationRpc, stage: 'execute' });
    const { from, to, value, data, chainId } = prepared.transaction;
    const ownerAddress = /^0\.0\.[1-9]\d*$/.test(owner) ? await resolveOwner(owner) : owner;
    if (address(ownerAddress) !== prepared.owner || sender !== from) {
      throw new Error('The exposure owner or signing wallet differs from the vault owner or executor');
    }
    const [nonce, gas, price] = await Promise.all([
      sourceRpc('eth_getTransactionCount', [sender, 'pending']),
      sourceRpc('eth_estimateGas', [{ from, to, data, value }]), sourceRpc('eth_gasPrice', []),
    ]);
    const gasLimit = (BigInt(gas) * 125n + 99n) / 100n;
    const unsigned = { type: 0, chainId, to, data, value, nonce: Number(BigInt(nonce)), gasLimit, gasPrice: BigInt(price) };
    if (!Number.isSafeInteger(unsigned.nonce) || unsigned.nonce < 0 || gasLimit <= 0n || unsigned.gasPrice <= 0n) {
      throw new Error('Source RPC returned invalid transaction nonce, gas or gas price');
    }
    entry = await journalSignedBridge(pool, job, { sender, unsigned, sign: (tx) => signer.signTransaction(tx) });
  }
  if (entry.state !== 'submitted') return { state: entry.state, sourceHash: entry.sourceHash ?? null };

  const { sourceHash, signedTransaction } = entry;
  const result = { state: 'submitted', sourceHash };
  const known = async () => (await sourceRpc('eth_getTransactionByHash', [sourceHash]))?.hash?.toLowerCase() === sourceHash;
  const chain = await sourceRpc('eth_chainId', []);
  if (Number(chain) !== LAYERZERO_TESTNETS[plan.sourceEid].chainId) throw new Error('Bridge submission RPC is on another chain');
  if (await known()) return result;
  const block = await sourceRpc('eth_getBlockByNumber', ['latest', false]);
  if (BigInt(block.timestamp) >= BigInt(plan.terms.deadline)) return { ...result, state: 'EXPIRED_AWAITING_EVIDENCE' };
  let broadcastHash;
  try {
    broadcastHash = await sourceRpc('eth_sendRawTransaction', [signedTransaction]);
  } catch (error) {
    if (await known()) return result;
    throw new Error(`Bridge transaction ${sourceHash} is journaled. The RPC did not confirm submission.`, { cause: error });
  }
  if (broadcastHash?.toLowerCase() !== sourceHash) throw new Error('Bridge RPC returned a different transaction hash');
  return result;
}
