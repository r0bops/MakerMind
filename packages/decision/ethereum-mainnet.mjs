import { isHexString, toQuantity } from 'ethers';

export async function ethereumMainnetRpc(method, params, { allowPending = false } = {}) {
  const endpoint = process.env.MAKERMIND_ETHEREUM_RPC_URL || 'https://ethereum-rpc.publicnode.com';
  const response = await fetch(endpoint, {
    method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!response.ok) throw new Error('Ethereum mainnet RPC returned HTTP ' + response.status);
  const body = await response.json();
  if (body.error || (body.result == null && !(allowPending && body.result === null))) throw new Error('Ethereum mainnet RPC could not read ' + method);
  return body.result;
}

export async function readEthereumBlock(rpc, tag) {
  const [chain, block] = await Promise.all([rpc('eth_chainId', []), rpc('eth_getBlockByNumber', [tag, false])]);
  if (chain !== '0x1' || !isHexString(block?.hash, 32) || !/^0x[0-9a-f]+$/i.test(block.number) ||
      !/^0x[0-9a-f]+$/i.test(block.timestamp) || (tag !== 'latest' && toQuantity(block.number) !== tag)) {
    throw new Error('Ethereum mainnet observation block does not match');
  }
  return { number: String(BigInt(block.number)), hash: block.hash, observedAt: new Date(Number(BigInt(block.timestamp)) * 1000).toISOString() };
}
