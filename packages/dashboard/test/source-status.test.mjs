import assert from 'node:assert/strict';
import test from 'node:test';

import { AbiCoder, id, toBeHex } from 'ethers';
import { ASSETS } from '../lib/assets.js';
import { assessEthUsd } from '../lib/eth-usd-reference.js';
import { compareVenueQuotes, quoteNetworks, readSaucerswapEthQuote, readUniswapEthQuote, saucerswapEthQuote } from '../lib/venue-quotes.js';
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
  assert.equal(quote.priceBaseUnits, '9900000000');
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
  await assert.rejects(readSaucerswapEthQuote(pair, venue, rpc, now + 181000), /current mainnet block/);
  await assert.rejects(readSaucerswapEthQuote(pair, venue, (method, args) => method === 'eth_chainId' ? '0x128' : rpc(method, args), now), /mainnet block/);
  await assert.rejects(readSaucerswapEthQuote(pair, venue, (method, args) => method === 'eth_getBlockByNumber' && args[0] === head.number
    ? { ...head, hash: '0x' + '2'.repeat(64) } : rpc(method, args), now), /block changed/);
});

test('mainnet ETH marks use pool token order and verify the factory and stablecoin conversion', async () => {
  const abi = AbiCoder.defaultAbiCoder(), now = Date.now();
  const head = { hash: '0x' + '2'.repeat(64), number: '0x81', timestamp: toBeHex(Math.floor(now / 1000)) };
  for (const venue of [ASSETS.eth.venues.uniswap, ASSETS.eth.venues.robinhood]) {
    const ethFirst = venue.chainId === 4663;
    const tokens = ethFirst ? [venue.token, venue.quoteToken] : [venue.quoteToken, venue.token];
    const ratio = ethFirst ? (2n << 96n) / 1000000n : 500000n << 96n;
    const indexed = { id: venue.network + '_' + venue.pool, attributes: { address: venue.pool, name: 'unrelated display name',
      base_token_price_usd: '0.99', quote_token_price_usd: '777', volume_usd: { h24: '10000' } },
      relationships: { base_token: { data: { id: venue.network + '_' + venue.quoteToken } },
        quote_token: { data: { id: venue.network + '_' + venue.token } } } };
    let registered = venue.pool;
    const rpc = async (method, params) => {
      if (method === 'eth_chainId') return toBeHex(venue.chainId);
      if (method === 'eth_getBlockByNumber') return head;
      const [{ to, data }, block] = params;
      assert.equal(block, head.number);
      const selector = data.slice(0, 10);
      const is = signature => selector === id(signature).slice(0, 10);
      if (is('decimals()')) return abi.encode(['uint8'], [to.toLowerCase() === venue.token ? 18 : 6]);
      if (is('balanceOf(address)')) return abi.encode(['uint256'], [to.toLowerCase() === venue.token ? 2n * 10n**18n : 5000000n]);
      if (is('getPool(address,address,uint24)')) {
        assert.equal(to, venue.factory);
        assert.deepEqual([...abi.decode(['address','address','uint24'], '0x' + data.slice(10))].map(String).map(v => v.toLowerCase()),
          [...tokens, String(venue.fee)]);
        return abi.encode(['address'], [registered]);
      }
      assert.equal(to, venue.pool);
      if (is('factory()')) return abi.encode(['address'], [venue.factory]);
      if (is('slot0()')) return abi.encode(['uint160','int24','uint16','uint16','uint16','uint8','bool'], [ratio,0,0,0,0,0,true]);
      if (is('liquidity()')) return abi.encode(['uint128'], [123n]);
      if (is('fee()')) return abi.encode(['uint24'], [venue.fee]);
      assert.ok(is('token0()') || is('token1()'));
      return abi.encode(['address'], [tokens[is('token0()') ? 0 : 1]]);
    };
    const mark = await readUniswapEthQuote(indexed, venue, rpc, now);
    assert.ok(Math.abs(mark.quotePerEth - 4) < 1e-12);
    assert.ok(Math.abs(mark.price - 3.96) < 1e-12);
    assert.ok(Math.abs(mark.liquidity - 12.87) < 1e-12);
    assert.equal(mark.block, '129');
    assert.equal(mark.volume24h, 10000);
    await assert.rejects(readUniswapEthQuote({ ...indexed, id: 'another pool' }, venue, rpc, now), /Unexpected indexed ETH pair/);
    await assert.rejects(readUniswapEthQuote({ ...indexed, attributes: { ...indexed.attributes, base_token_price_usd: null } }, venue, rpc, now), /conversion/);
    registered = venue.token;
    await assert.rejects(readUniswapEthQuote(indexed, venue, rpc, now), /Unregistered mainnet pool/);
  }
});

test('independent ETH/USD check uses the configured limit and ages pinned sources on cached reads', () => {
  const now = 1796500000000;
  const venue = ASSETS.eth.venues.uniswap;
  const pool = { network: quoteNetworks.uniswap, contract: venue.pool, observedAt: new Date(now).toISOString(),
    blockHash: '0x' + '1'.repeat(64), priceSource: 'Uniswap v3 pool slot0', priceBaseUnits: '202000000000' };
  const trade = { snapshot: 'kraken:XETHZUSD:trade:12', observationKind: 'provider-timestamp',
    priceBaseUnits: '200000000000', observedAt: now / 1000 - 100, fetchedAt: now / 1000 };
  const check = (q, t, limit, at = now) => assessEthUsd({ uniswap: q }, t, limit, at).checks.uniswap;
  assert.equal(check(pool, trade, '100').valid, true);
  assert.equal(check({ ...pool, priceBaseUnits: '202000000001' }, trade, '100').reason, 'MARK_DIVERGENCE');
  assert.equal(check(pool, trade, '99').reason, 'MARK_DIVERGENCE');
  for (const limit of ['', undefined, '-1', '1.5', '10001']) {
    assert.equal(check(pool, trade, limit).reason, 'DIVERGENCE_LIMIT_UNCONFIGURED');
  }
  assert.equal(check(pool, trade, '100', now + 21000).reason, 'REFERENCE_AGE');
  assert.equal(check({ ...pool, observedAt: new Date(now - 121000).toISOString() }, trade, '100').reason, 'MARK_AGE');
  assert.equal(check(pool, null, '100').reason, 'MISSING_REFERENCE');
  assert.equal(check(pool, { ...trade, snapshot: 'kraken:USDCUSD:trade:12' }, '100').reason, 'MISSING_REFERENCE');
  for (const patch of [{ stale: true }, { contract: 'another pool' }, { network: 'eip155:11155111' }, { blockHash: null }]) {
    assert.equal(check({ ...pool, ...patch }, trade, '100').reason, 'NO_CURRENT_POOL_MARK');
  }
});
