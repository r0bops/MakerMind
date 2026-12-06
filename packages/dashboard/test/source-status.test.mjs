import assert from 'node:assert/strict';
import test from 'node:test';

import { AbiCoder, id, toBeHex } from 'ethers';
import { ASSETS } from '../lib/assets.js';
import { compareVenueQuotes, quoteNetworks, readSaucerswapEthQuote, saucerswapEthQuote } from '../lib/venue-quotes.js';
import { aggregateSourceStatus, chainObservedAt } from '../lib/source-status.js';

const complete = {
  chain: { status: 'live' },
  exposure: { status: 'live' },
  shifts: { status: 'empty' },
  scoring: { status: 'verified' },
  vault: { status: 'live' },
};

test('a complete snapshot is live, including an empty journal', () => {
  assert.equal(aggregateSourceStatus(complete, [{ status: 'live' }, { status: 'empty' }]), 'live');
});

test('a cached, missing, stale, or mismatched required read is partial', () => {
  assert.equal(aggregateSourceStatus({ ...complete, chain: { status: 'cached' } }), 'partial');
  assert.equal(aggregateSourceStatus({ ...complete, scoring: { status: 'mismatch' } }), 'partial');
  assert.equal(aggregateSourceStatus({ ...complete, exposure: { status: 'unavailable' } }), 'partial');
  assert.equal(aggregateSourceStatus(complete, [{ status: 'cached' }]), 'partial');
  assert.equal(aggregateSourceStatus(complete, [{ status: 'unavailable' }]), 'partial');
  assert.equal(aggregateSourceStatus(complete, [null]), 'partial');
  assert.equal(aggregateSourceStatus({ ...complete, vault: undefined }), 'partial');
});

test('only a snapshot whose every required read failed is unavailable', () => {
  assert.equal(aggregateSourceStatus({
    chain: { status: 'unavailable' },
    exposure: { status: 'unavailable' },
    shifts: { status: 'unavailable' },
    scoring: { status: 'unavailable' },
    vault: { status: 'unavailable' },
  }, [{ status: 'unavailable' }, { status: 'unavailable' }]), 'unavailable');
  assert.equal(aggregateSourceStatus(), 'unavailable');
});

test('a cached chain keeps the original observation time', () => {
  const observedAt = '2026-12-05T02:25:00.000Z';
  const cached = { at: Date.parse('2026-12-05T02:30:00.000Z'), servedAt: '2026-12-05T02:31:00.000Z',
    source: { status: 'cached', observedAt } };
  assert.equal(chainObservedAt(cached), observedAt);
});

test('legacy cached payloads fall back to the chain read time, never the serve time', () => {
  const at = Date.parse('2026-12-05T02:30:00.000Z');
  assert.equal(chainObservedAt({ at, servedAt: '2026-12-05T02:31:00.000Z' }), new Date(at).toISOString());
  assert.equal(chainObservedAt({ servedAt: '2026-12-05T02:31:00.000Z' }), null);
  assert.equal(chainObservedAt(null), null);
});

test('the mainnet ETH quote uses the configured pool ratio and quote currency', () => {
  const venue = ASSETS.eth.venues.saucerswap;
  const pair = { id: 42, contractId: '0.0.9774523', fee: 1500, liquidity: '1000', sqrtRatioX96: String(1n << 96n),
    tokenA: { id: '0.0.456858', decimals: 6, priceUsd: 0.99 }, tokenB: { id: '0.0.9770617', decimals: 8, priceUsd: 777 },
    amountA: '2000000', amountB: '100000000' };
  const quote = saucerswapEthQuote(pair, venue);
  assert.equal(quote.quotePerEth, 100);
  assert.equal(quote.price, 99);
  assert.equal(quote.liquidity, 100.98);
  assert.equal(quoteNetworks.robinhood, 'eip155:4663');
  for (const patch of [{ contractId: '0.0.1' }, { fee: 500 }, { tokenB: pair.tokenA }, { liquidity: '0' },
    { tokenA: { ...pair.tokenA, priceUsd: null } }, { sqrtRatioX96: '0' }]) {
    assert.throws(() => saucerswapEthQuote({ ...pair, ...patch }, venue));
  }
});

test('a cached or thin quote cannot set consensus or appear in sync', () => {
  const deep = { id: 'deep', price: 100, liquidity: 9000, volume24h: 3000 };
  const active = { id: 'active', price: 90, liquidity: 2000, volume24h: 3000 };
  for (const change of [{ stale: true }, { volume24h: 0 }, { liquidity: null }]) {
    const quotes = compareVenueQuotes({ deep: { ...deep, ...change }, active });
    assert.equal(quotes.active.reference, true);
    assert.equal(quotes.active.inSync, true);
    assert.equal(quotes.deep.inSync, false);
  }
  const result = compareVenueQuotes({ deep: { ...deep, stale: true }, active: { ...active, price: 0 } });
  assert.equal(result.deep.reference, false);
  assert.equal(result.deep.gap, null);
  assert.equal(result.active, undefined);
});

test('the ETH desk derives the pool mark and reserves from one canonical Hedera block', async () => {
  const venue = ASSETS.eth.venues.saucerswap, abi = AbiCoder.defaultAbiCoder();
  const now = Date.now(), head = { number: '0xff', hash: '0x' + '1'.repeat(64), timestamp: toBeHex(Math.floor(now / 1000)) };
  const pair = { ...venue, id: 42, contractId: venue.contract, tokenA: { id: venue.quoteToken, decimals: 6, priceUsd: 1 },
    tokenB: { id: venue.token, decimals: 8 }, sqrtRatioX96: '999', amountA: '1', amountB: '1', liquidity: '1' };
  const a = toBeHex(456858, 20), b = toBeHex(9770617, 20);
  const result = {
    'slot0()': abi.encode(['uint160','int24','uint16','uint16','uint16','uint8','bool'], [1n << 96n,0,0,0,0,0,true]),
    'fee()': abi.encode(['uint24'], [1500]), 'token0()': abi.encode(['address'], [a]),
    'token1()': abi.encode(['address'], [b]), 'liquidity()': abi.encode(['uint128'], [1000]),
  };
  const rpc = async (method, params) => {
    if (method === 'eth_chainId') return '0x127';
    if (method === 'eth_getBlockByNumber') return head;
    assert.equal(method, 'eth_call');
    const [call, tag] = params;
    assert.equal(tag, head.number);
    if (call.data.startsWith(id('balanceOf(address)').slice(0,10))) {
      assert.equal('0x' + call.data.slice(-40), venue.address);
      return abi.encode(['uint256'], [call.to.toLowerCase() === a.toLowerCase() ? 2000000 : 100000000]);
    }
    assert.equal(call.to, venue.address);
    return Object.entries(result).find(([signature]) => id(signature).slice(0,10) === call.data)[1];
  };
  const quote = await readSaucerswapEthQuote(pair, venue, rpc, now);
  assert.equal(quote.price, 100);
  assert.equal(quote.liquidity, 102);
  assert.equal(quote.blockHash, head.hash);
  assert.equal(quote.observedAt, new Date(Number(BigInt(head.timestamp)) * 1000).toISOString());
  await assert.rejects(readSaucerswapEthQuote(pair, venue, rpc, now + 181000), /current Hedera mainnet block/);
  await assert.rejects(readSaucerswapEthQuote(pair, venue, (method, args) => method === 'eth_chainId' ? '0x128' : rpc(method, args), now), /mainnet block/);
  await assert.rejects(readSaucerswapEthQuote(pair, venue, (method, args) => method === 'eth_getBlockByNumber' && args[0] === head.number
    ? { ...head, hash: '0x' + '2'.repeat(64) } : rpc(method, args), now), /block changed/);
});
