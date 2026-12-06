// Only public account and contract reads run in the setup server.
import { setTimeout as wait } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { readAccount } from './operator-profile.mjs';
import { hederaRpc, venues } from '../packages/decision/mainnet-setup.mjs';
import { prepareHederaVault } from '../packages/decision/mainnet-vault.mjs';

const address = /^0x[0-9a-f]{40}$/i;
const zero = /^0x0{40}$/i;

export async function fundingRecipients(profile, vault = '', { account = readAccount, rpc = hederaRpc } = {}) {
  if (profile?.network !== 'mainnet' || !profile.agentAccount) throw new Error('Save a mainnet owner and agent wallet first.');
  if (await rpc('eth_chainId', []) !== '0x127') throw new Error('Hedera mainnet RPC required.');
  const owner = (await account('mainnet', profile.owner, 'owner')).address;
  if (!address.test(owner) || zero.test(owner) || (profile.mainnet?.ownerAlias && profile.mainnet.ownerAlias.toLowerCase() !== owner.toLowerCase()))
    throw new Error('The owner alias does not match the saved wallet.');
  let agent;
  try {
    agent = (await account('mainnet', profile.agentAccount, 'agent')).address;
  } catch (error) {
    if (error.code !== 'AGENT_ADDRESS_NOT_INDEXED' || !address.test(profile.agentAccount) || /^0x0{24}/i.test(profile.agentAccount)) throw error;
    agent = profile.agentAccount;
  }
  if (!address.test(agent) || zero.test(agent) || owner.toLowerCase() === agent.toLowerCase() ||
      await rpc('eth_getCode', [agent, 'latest']) !== '0x') throw new Error('Use a separate agent wallet account.');
  if (vault) {
    if (!address.test(vault) || zero.test(vault)) throw new Error('Enter the deployed vault EVM address.');
    const artifact = await readFile(new URL('../packages/foundry/out/MandateVault.sol/MandateVault.json', import.meta.url), 'utf8')
      .catch(() => { throw new Error('Run npm run foundry:build to verify the deployed vault.'); });
    const head = { number: await rpc('eth_blockNumber', []) };
    await prepareHederaVault({ ...venues.hedera, head }, { owner, executor: agent, vault }, JSON.parse(artifact), rpc);
  }
  return { owner, agent, vault };
}

export async function fundingRead(operation) {
  for (let attempt = 0; ; attempt++) {
    try { return await operation(); }
    catch (error) {
      if (!/HTTP 429/.test(error.message) || attempt >= 2) throw error;
      await wait(1000 * 2 ** attempt);
    }
  }
}

export async function fundingPreview(profile, vault, preflight, rpc = hederaRpc) {
  const ids = await fundingRecipients(profile, vault);
  const balances = {};
  for (const role of vault ? ['owner', 'agent', 'vault'] : ['owner', 'agent']) {
    balances[role] = await rpc('eth_getBalance', [ids[role], role === 'owner' && preflight ? 'pending' : 'latest']);
  }
  if (!preflight) return { ...ids, balances };
  const { role, value, target } = preflight;
  if (!['agent', 'vault'].includes(role) || !ids[role] || ![value, target].every(n => /^0x[0-9a-f]{1,24}$/i.test(n)) ||
      BigInt(value) <= 0n || BigInt(value) % 10000000000n !== 0n) throw new Error('Invalid HBAR top-up.');
  if (BigInt(target) - BigInt(balances[role]) !== BigInt(value)) return { ...ids, balances };
  const tx = { from: ids.owner, to: ids[role], value };
  const head = await rpc('eth_blockNumber', []);
  const nonce = await rpc('eth_getTransactionCount', [ids.owner, head]);
  if (BigInt(await rpc('eth_getTransactionCount', [ids.owner, 'pending'])) !== BigInt(nonce))
    throw new Error('A transaction is pending for this owner. Wait for wallet activity to settle, then check again.');
  if (preflight.originalHead) {
    if (!/^0x[0-9a-f]{1,16}$/i.test(preflight.originalHead) || BigInt(preflight.originalHead) > BigInt(head))
      throw new Error('Invalid original funding block.');
    const originalNonce = await rpc('eth_getTransactionCount', [ids.owner, preflight.originalHead]);
    if (BigInt(originalNonce) !== BigInt(nonce))
      throw new Error('The owner nonce changed. Reconcile the original transfer with its wallet activity hash.');
  }
  const gas = await rpc('eth_estimateGas', [tx]);
  const price = await rpc('eth_gasPrice', []);
  return { ...ids, balances, gas, price, head, nonce };
}

// Reconciliation is read-only, including when the wallet is disconnected after submission.
export async function fundingReceipt(hash, rpc = hederaRpc, chain = '0x127') {
  if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error('Enter an EVM transaction hash.');
  if (await rpc('eth_chainId', []) !== chain) throw new Error('Unexpected receipt network.');
  const receipt = await rpc('eth_getTransactionReceipt', [hash], { allowPending: true });
  if (!receipt) return { receipt: null };
  const tx = await rpc('eth_getTransactionByHash', [hash]);
  const block = await rpc('eth_getBlockByNumber', [receipt.blockNumber, false]);
  return { receipt: { blockNumber: receipt.blockNumber, blockHash: receipt.blockHash,
    transactionHash: receipt.transactionHash, status: receipt.status },
    tx: { from: tx.from, to: tx.to, value: tx.value, nonce: tx.nonce, input: tx.input, hash: tx.hash, blockHash: tx.blockHash },
    block: { hash: block.hash } };
}
