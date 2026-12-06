// Reconcile a single v3 LP against its deposited inventory at one mainnet block.
import { toQuantity } from 'ethers';
import { ethereumMainnetRpc, readEthereumBlock } from './ethereum-mainnet.mjs';
import { readEthereumPosition } from './ethereum-position.mjs';

const [tokenId, custodian, mint, height, ...extra] = process.argv.slice(2);
try {
  if (!tokenId || !custodian || !mint || extra.length || (height != null && !/^\d+$/.test(height))) {
    throw new Error('Use npm run uniswap:position -- <token-id> <custodian> <opening-tx-hash> [decimal-block]');
  }
  const cutoff = height ?? (await readEthereumBlock(ethereumMainnetRpc, 'latest')).number;
  const result = await readEthereumPosition({ tokenId, custodian, mint, blockTag: toQuantity(BigInt(cutoff)) });
  console.log(JSON.stringify(result, null, 2));
  if (result.valuation?.status !== 'reconciled' || result.valuation.afterPositionGasRaw == null) process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
