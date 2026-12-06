// Read-only SaucerSwap V2 discovery for the proposed mainnet NVDA pool.
import assert from 'node:assert/strict';
import { Interface, ZeroAddress } from 'ethers';
import { readPoolSwaps } from './saucerswap-pool-swaps.mjs';
import { hederaAddress } from './hedera-market.mjs';

const mirror = 'https://mainnet-public.mirrornode.hedera.com/api/v1';
const relay = 'https://mainnet.hashio.io/api';
const factory = '0.0.3946833';
const router = hederaAddress('0.0.3949434');
const nvda = '0.0.10839711';
const tokenIds = [nvda, '0.0.456858', '0.0.1456986'];
const pool = new Interface(['function factory() view returns (address)', 'function token0() view returns (address)',
  'function token1() view returns (address)', 'function fee() view returns (uint24)', 'function liquidity() view returns (uint128)']);
const factoryAbi = new Interface(['function getPool(address,address,uint24) view returns(address)',
  'function feeAmountTickSpacing(uint24) view returns(int24)']);
async function json(url, options) {
  const response = await fetch(url, { signal: AbortSignal.timeout(12000), ...options });
  if (!response.ok) throw new Error('HTTP ' + response.status + ' from ' + url);
  return response.json();
}
async function rpc(method, params) {
  const { result, error } = await json(relay, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  if (error || result == null) throw new Error(error?.message ?? 'Missing Hedera RPC result');
  return result;
}
assert.equal(BigInt(await rpc('eth_chainId', [])), 295n);
const [height, ...extra] = process.argv.slice(2);
assert.ok(extra.length === 0 && (height === undefined || /^\d+$/.test(height)), 'Usage: node check-nvda-pools.mjs [decimal-block]');
const tag = height === undefined ? 'latest' : '0x' + BigInt(height).toString(16);
const block = await rpc('eth_getBlockByNumber', [tag, false]);
if (height !== undefined) assert.equal(BigInt(block.number), BigInt(height));
async function read(to, abi, method, args = []) {
  const data = await rpc('eth_call', [{ to, data: abi.encodeFunctionData(method, args) }, block.number]);
  return abi.decodeFunctionResult(method, data)[0];
}
const [knownPool, factoryContract, listed, ...tokens] = await Promise.all([
  json(mirror + '/contracts/0.0.3948521'), json(mirror + '/contracts/' + factory),
  json('https://api.saucerswap.finance/v2/pools'), ...tokenIds.map(id => json(mirror + '/tokens/' + id)),
]);
assert.equal(knownPool.deleted, false);
assert.equal(factoryContract.contract_id, factory);
assert.equal(factoryContract.deleted, false);
const address = hederaAddress(factory);
assert.equal((await read(router, pool, 'factory')).toLowerCase(), address.toLowerCase());
assert.equal((await read(knownPool.evm_address, pool, 'factory')).toLowerCase(), address.toLowerCase());
const fees = [...new Set([100, 500, 1500, 2500, 3000, 10000, ...listed.map(row => row.fee)])].sort((a, b) => a - b);
const tiers = (await Promise.all(fees.map(async fee => ({ fee, spacing: Number(await read(address, factoryAbi, 'feeAmountTickSpacing', [fee])) })))).filter(tier => tier.spacing > 0);
assert.ok(tiers.length);
const pairs = [];
for (const [index, token] of tokens.entries()) {
  assert.equal(token.token_id, tokenIds[index]);
  assert.equal(token.deleted, false);
}
for (const token of tokens.slice(1)) {
  const quotes = await Promise.all(tiers.map(async ({ fee, spacing }) => {
    const a = hederaAddress(nvda), b = hederaAddress(token.token_id);
    const found = await read(address, factoryAbi, 'getPool', [a, b, fee]);
    if (found === ZeroAddress) return { fee, spacing, pool: null };
    const [factoryAddress, token0, token1, tier, liquidity] = await Promise.all(
      ['factory', 'token0', 'token1', 'fee', 'liquidity'].map(method => read(found, pool, method)));
    assert.equal(factoryAddress.toLowerCase(), address.toLowerCase());
    assert.deepEqual([token0, token1].map(id => id.toLowerCase()).sort(), [a, b].map(id => id.toLowerCase()).sort());
    assert.equal(Number(tier), fee);
    return { fee, spacing, pool: found, liquidity: String(liquidity),
      activity: await readPoolSwaps(rpc, found, router, block.number) };
  }));
  pairs.push({ quote: token.token_id, symbol: token.symbol, quotes });
}
assert.equal((await rpc('eth_getBlockByNumber', [block.number, false])).hash, block.hash, 'Observation block changed');
console.log(JSON.stringify({ network: 'hedera:mainnet', chainId: 295, factory,
  block: String(BigInt(block.number)), hash: block.hash, at: new Date(Number(BigInt(block.timestamp)) * 1000).toISOString(),
  sourcePool: knownPool.contract_id, base: nvda, tokenMetadata: tokens.map(({ token_id, symbol, decimals }) => ({ id: token_id, symbol, decimals })),
  tiersChecked: fees, pairs }, null, 2));
