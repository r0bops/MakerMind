import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ZeroAddress } from 'ethers';
import { discoverReferenceVenues } from '../hedera-reference-venues.mjs';
import { VERIFIED_MARKET } from '../hedera-market.mjs';

test('reference discovery separates the execution pool from other pools and intersects two-hop assets', async () => {
  const { base, quote, venue } = VERIFIED_MARKET;
  const alternate = '0x' + '1'.repeat(40);
  const observedBlocks = new Set();
  const call = async (_, abi, method, args, overrides, tag) => {
    observedBlocks.add(tag);
    if (method === 'factory') return ['0x' + '2'.repeat(40)];
    if (method === 'getPair') return [ZeroAddress];
    return [args[2] === venue.fee ? venue.poolAddress : args[2] === 500 ? alternate : ZeroAddress];
  };
  const row = (a, b, contractId, fee) => ({ tokenA: { id: a }, tokenB: { id: b }, contractId, fee });
  const list = async path => path === '/pools' ? [row(base.id, '0.0.5', '0.0.1'), row(quote.id, '0.0.6', '0.0.2')] :
    [row('0.0.5', quote.id, '0.0.3', 500), row(base.id, quote.id, venue.pool, venue.fee)];
  const result = await discoverReferenceVenues({ number: '0x11', hash: '0xabc' }, call, list);
  assert.deepEqual(result.alternateDirectPools, [{ version: 2, fee: 500, pool: alternate }]);
  assert.deepEqual(result.catalog.twoHopIntermediates, ['0.0.5']);
  assert.deepEqual([...observedBlocks], ['0x11']);
  await assert.rejects(discoverReferenceVenues({ number: '0x11' }, async () => [ZeroAddress], list), /execution pool/);
});
