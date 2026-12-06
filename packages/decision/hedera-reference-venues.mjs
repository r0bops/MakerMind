// Look for another observable market for the funded tokens. Discovery never grants execution authority.
import { Interface, ZeroAddress } from 'ethers';
import { VERIFIED_MARKET, hederaAddress } from './hedera-market.mjs';

const catalog = 'https://test-api.saucerswap.finance';
const factoryAbi = new Interface(['function factory() view returns(address)', 'function getPair(address,address) view returns(address)',
  'function getPool(address,address,uint24) view returns(address)']);

async function readCatalog(path) {
  const response = await fetch(catalog + path, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`SaucerSwap pool catalog returned HTTP ${response.status}`);
  const rows = await response.json();
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('SaucerSwap pool catalog unavailable');
  return rows;
}

export async function discoverReferenceVenues(block, call, list = readCatalog) {
  const { base, quote, venue } = VERIFIED_MARKET;
  const pair = [hederaAddress(base.id), hederaAddress(quote.id)];
  const read = async (to, name, args = []) => (await call(to, factoryAbi, name, args, {}, block.number))[0];
  const [v1, v2, v1Factory] = await Promise.all([list('/pools'), list('/v2/pools'), read(hederaAddress('0.0.19264'), 'factory')]);
  const tiers = [...new Set([500, 1500, 3000, 10000, ...v2.map(row => row.fee)])].sort((a, b) => a - b);
  const [v1Pool, ...v2Pools] = await Promise.all([read(v1Factory, 'getPair', pair),
    ...tiers.map(fee => read(venue.factoryAddress, 'getPool', [...pair, fee]))]);
  if (v2Pools[tiers.indexOf(venue.fee)].toLowerCase() !== venue.poolAddress.toLowerCase()) {
    throw new Error('The V2 factory did not reproduce the execution pool at this block');
  }
  const poolAt = address => address === ZeroAddress ? null : address;
  const direct = [{ version: 1, pool: poolAt(v1Pool) },
    ...tiers.map((fee, index) => ({ version: 2, fee, pool: poolAt(v2Pools[index]) }))];
  const indexed = [...v1, ...v2].filter(({ tokenA, tokenB }) => [tokenA.id, tokenB.id].some(id => id === base.id || id === quote.id));
  const intermediate = (id, other) => new Set(indexed.flatMap(({ tokenA, tokenB }) => {
    const peer = tokenA.id === id ? tokenB.id : tokenB.id === id ? tokenA.id : null;
    return peer && peer !== other && peer !== id ? [peer] : [];
  }));
  const fromQuote = intermediate(quote.id, base.id);
  return { block: String(BigInt(block.number)), hash: block.hash, pair: [base.id, quote.id], executionPool: venue.poolAddress,
    v1Factory, v2Factory: venue.factoryAddress, direct,
    alternateDirectPools: direct.filter(row => row.pool && row.pool.toLowerCase() !== venue.poolAddress.toLowerCase()),
    catalog: { sources: [catalog + '/pools', catalog + '/v2/pools'], v1Count: v1.length, v2Count: v2.length,
      matchingPools: indexed.map(row => row.contractId), twoHopIntermediates: [...intermediate(base.id, quote.id)].filter(id => fromQuote.has(id)).sort() } };
}
