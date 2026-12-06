import assert from 'node:assert/strict';
import test from 'node:test';

import { ASSETS } from '../lib/assets.js';
import { compareVenueQuotes, quoteNetworks, saucerswapEthQuote } from '../lib/venue-quotes.js';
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
