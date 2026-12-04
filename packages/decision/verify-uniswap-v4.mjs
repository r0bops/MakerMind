import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { preflightUniswapMint, reconcileUniswapMint, robinhoodPool, robinhoodTestnetRpc } from './uniswap-v4-position.mjs';
import { sha256 } from './trail.mjs';

export async function verifiedMintRecord(terms, hash) {
  const evidence = await reconcileUniswapMint(robinhoodTestnetRpc, terms, hash);
  const hcs = { type: 'UniswapV4Mint', version: 1, chainId: Number(evidence.chainId), txHash: evidence.hash,
    blockHash: evidence.blockHash, positionManager: robinhoodPool.manager, poolId: robinhoodPool.id,
    tokenId: evidence.tokenId.toString(), evidenceHash: sha256(evidence) };
  return { terms, evidence, hcs };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , first, second] = process.argv;
  const preflight = first === 'preflight';
  const planFile = preflight ? second : first;
  if (!planFile || (!preflight && !/^0x[0-9a-f]{64}$/i.test(second ?? ''))) {
    throw new Error('Usage: node verify-uniswap-v4.mjs preflight <public mint plan.json> | <public mint plan.json> <transaction hash>');
  }
  const terms = JSON.parse(readFileSync(planFile, 'utf8'));
  const result = preflight ? await preflightUniswapMint(robinhoodTestnetRpc, terms) : await verifiedMintRecord(terms, second);
  console.log(JSON.stringify(result, (_, value) => typeof value === 'bigint' ? value.toString() : value, 2));
}
