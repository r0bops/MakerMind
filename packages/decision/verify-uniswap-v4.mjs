import { readFileSync } from 'node:fs';
import { reconcileUniswapMint, robinhoodPool } from './uniswap-v4-position.mjs';
import { sha256 } from './trail.mjs';

const [, , planFile, hash] = process.argv;
if (!planFile || !/^0x[0-9a-f]{64}$/i.test(hash ?? '')) {
  throw new Error('Usage: node verify-uniswap-v4.mjs <public mint plan.json> <transaction hash>');
}

const endpoint = process.env.MAKERMIND_RHC_RPC_URL ?? 'https://rpc.testnet.chain.robinhood.com';
async function rpc(method, params) {
  const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(20_000) });
  const result = await response.json();
  if (result.error || result.result === undefined) throw new Error(`${method}: ${result.error?.message ?? 'missing result'}`);
  return result.result;
}

const terms = JSON.parse(readFileSync(planFile, 'utf8'));
const evidence = await reconcileUniswapMint(rpc, terms, hash);
const hcs = { type: 'UniswapV4Mint', version: 1, chainId: Number(evidence.chainId), txHash: evidence.hash,
  blockHash: evidence.blockHash, positionManager: robinhoodPool.manager, poolId: robinhoodPool.id,
  tokenId: evidence.tokenId.toString(), evidenceHash: sha256(evidence) };
console.log(JSON.stringify({ terms, evidence, hcs }, (_, value) => typeof value === 'bigint' ? value.toString() : value, 2));
