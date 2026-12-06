import assert from 'node:assert/strict';
import test from 'node:test';
import { TRADING_API, TRADING_MARKETS, normalizeTradingQuote, readTradingApiQuote, tradingQuoteGapBps,
  tradingQuoteRequest, unavailableTradingQuote } from '../uniswap-trading-api.mjs';

const market = TRADING_MARKETS['robinhood-tsla-usdg'];
const classic = { requestId: 'req-1', routing: 'CLASSIC',
  quote: { quoteId: 'q-1', output: { amount: '405330' }, gasFeeUSD: '0.01', priceImpact: 0.02, blockNumber: '123' } };
const reply = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('the request sells the base token on the market chain in base units', () => {
  const request = tradingQuoteRequest({ market, size: '0.001' });
  assert.equal(request.tokenIn, market.base.address);
  assert.equal(request.tokenOut, market.quote.address);
  assert.equal(request.tokenInChainId, '4663');
  assert.equal(request.tokenOutChainId, '4663');
  assert.deepEqual(request.protocols, ['V2', 'V3', 'V4']);
  assert.equal(request.routingPreference, undefined);
  assert.equal(request.amount, '1000000000000000');
  assert.equal(request.type, 'EXACT_INPUT');
});

test('a buy request spends the quote token', () => {
  const request = tradingQuoteRequest({ market, size: '10', direction: 'BUY_BASE' });
  assert.equal(request.tokenIn, market.quote.address);
  assert.equal(request.amount, '10000000');
});

test('a classic quote is normalized to quote units per base token', () => {
  const quote = normalizeTradingQuote({ body: classic, market, size: '0.001', now: Date.parse('2026-12-06T10:00:00Z') });
  assert.equal(quote.status, 'live');
  assert.equal(quote.output.formatted, '0.40533');
  assert.equal(quote.price, '405.33');
  assert.equal(quote.priceUnit, 'USDG / TSLA');
  assert.equal(quote.routing, 'CLASSIC');
  assert.equal(quote.network.chainId, '4663');
});

test('a UniswapX order uses the starting output of the auction', () => {
  const body = { routing: 'DUTCH_V2', quote: { orderInfo: { outputs: [{ startAmount: '400000' }] } } };
  assert.equal(normalizeTradingQuote({ body, market, size: '0.001' }).price, '400.0');
});

test('a response without a positive output is rejected', () => {
  assert.throws(() => normalizeTradingQuote({ body: { quote: { output: { amount: '0' } } }, market, size: '0.001' }), /no positive output/);
  assert.throws(() => normalizeTradingQuote({ body: {}, market, size: '0.001' }), /no positive output/);
});

test('the reader sends the key and fails closed without one', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init }; return reply(200, classic)(); };
  const quote = await readTradingApiQuote({ apiKey: 'test-key', fetchImpl });
  assert.equal(seen.url, `${TRADING_API}/quote`);
  assert.equal(seen.init.headers['x-api-key'], 'test-key');
  assert.equal(JSON.parse(seen.init.body).tokenInChainId, '4663');
  assert.equal(quote.price, '405.33');
  await assert.rejects(readTradingApiQuote({ apiKey: '', fetchImpl }), /UNISWAP_API_KEY is not set/);
});

test('an API error names the status and the error code', async () => {
  await assert.rejects(readTradingApiQuote({ apiKey: 'k', fetchImpl: reply(401, { errorCode: 'Unauthorized' }) }),
    /HTTP 401 \(Unauthorized\)/);
});

test('the gap to the reference is in basis points of the reference', () => {
  const quote = normalizeTradingQuote({ body: classic, market, size: '0.001' });
  assert.equal(tradingQuoteGapBps({ quote, referencePriceBaseUnits: '40000000000' }), '133');
  assert.equal(tradingQuoteGapBps({ quote, referencePriceBaseUnits: undefined }), null);
});

test('an unavailable quote keeps the source and the reason', () => {
  assert.equal(unavailableTradingQuote(new Error('UNISWAP_API_KEY is not set')).status, 'not-configured');
  const quote = unavailableTradingQuote(new Error('Uniswap Trading API returned HTTP 503'));
  assert.equal(quote.status, 'unavailable');
  assert.equal(quote.source, 'uniswap-trading-api');
  assert.equal(quote.pair, 'TSLA/USDG');
});

test('a benchmark requires the returned chain, token addresses and exact input from a classic route', () => {
  const input = { token: market.base.address, amount: '1000000000000000' };
  const output = { token: market.quote.address, amount: '405330' };
  const normalize = (extra) => normalizeTradingQuote({ market, size: '0.001', body: {
    routing: 'CLASSIC', quote: { chainId: 4663, input, output, ...extra },
  } });
  assert.equal(normalize({}).pairVerified, true);
  for (const extra of [{ chainId: 46630 }, { input: { ...input, amount: '1' } },
    { input: { ...input, token: market.quote.address } }, { output: { ...output, token: market.base.address } }]) {
    assert.equal(normalize(extra).pairVerified, false);
  }
});

test('Ethereum mainnet quotes bind both directions, token units and the observed block', async () => {
  const marketId = 'ethereum-weth-usdc', market = TRADING_MARKETS[marketId];
  const now = 1700000000000, timestamp = '0x' + (now / 1000 - 10).toString(16);
  const block = { number: '0x7b', hash: '0x' + '1'.repeat(64), timestamp };
  const rpc = async (method, params) => {
    if (method === 'eth_chainId') return '0x1';
    assert.deepEqual(params, ['0x7b', false]);
    return block;
  };
  for (const direction of ['SELL_BASE', 'BUY_BASE']) {
    const size = direction === 'SELL_BASE' ? '0.001' : '2';
    const request = tradingQuoteRequest({ market, direction, size });
    const amountOut = direction === 'SELL_BASE' ? '2000000' : '1000000000000000';
    const body = { routing: 'CLASSIC', quote: { chainId: 1, blockNumber: '123',
      input: { token: request.tokenIn, amount: request.amount }, output: { token: request.tokenOut, amount: amountOut } } };
    const read = (response, overrides) => readTradingApiQuote({ marketId, size, direction, now,
      apiKey: 'test', fetchImpl: reply(200, response), rpc, ...overrides });
    const result = await read(body);
    assert.equal(result.price, '2000.0');
    assert.equal(result.blockHash, block.hash);
    assert.equal(Date.parse(result.expiresAt), now + 110000);
    assert.equal(result.network.chainId, '1');
    for (const patch of [{ chainId: 11155111 }, { input: { ...body.quote.input, amount: '1' } },
      { output: { ...body.quote.output, token: request.tokenIn } }, { blockNumber: null }]) {
      await assert.rejects(read({ ...body, quote: { ...body.quote, ...patch } }), /Ethereum mainnet/);
    }
    await assert.rejects(read({ ...body, routing: 'DUTCH_V2' }), /route or exact input/);
    await assert.rejects(read(body, { now: now + 110000 }), /observation window/);
    await assert.rejects(read(body, { rpc: async method => method === 'eth_chainId' ? '0x1' : { ...block, number: '0x7c' } }), /block does not match/);
  }
});
