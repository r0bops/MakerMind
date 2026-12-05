import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Interface } from 'ethers';
import { buildDecisionSnapshot, readSwapEvidence, SWAP_TOPIC, verifySnapshotDigest } from '../decision-snapshot.mjs';
import { hederaAddress, VERIFIED_MARKET } from '../hedera-market.mjs';
import { parsePrice, sqrtPriceFor } from '../pool-price.mjs';

const market = VERIFIED_MARKET;
const hash = `0x${'1'.repeat(64)}`;
const blockHash = `0x${'2'.repeat(64)}`;
const decisionAt = 1_800_000_000;
const decisionBlock = { number: '1100', hash: blockHash, timestamp: String(decisionAt - 10) };
const tradeBlock = { number: '1000', hash: `0x${'3'.repeat(64)}`, timestamp: String(decisionAt - 100) };
const decisionId = `desk:${'a'.repeat(64)}`;
const owner = market.vault.owner;
const vault = market.vault.id;
const sqrtPriceX96 = sqrtPriceFor(parsePrice('0.97827423'), true);
const poolAddress = market.venue.poolAddress;
const routerAddress = market.venue.routerAddress;
const base = hederaAddress(market.base.id);
const quoteToken = hederaAddress(market.quote.id);

const swapAbi = new Interface([
  'event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)',
]);
const routerAbi = new Interface([
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)',
]);

function evidence() {
  const { data, topics } = swapAbi.encodeEventLog('Swap', [
    market.trader.wallet, market.trader.wallet, 500000n, -487391n, sqrtPriceX96, 865229109n, -220n,
  ]);
  const log = { index: 3, address: poolAddress, topics, data, transaction_hash: hash,
    block_number: '1000', block_hash: tradeBlock.hash, timestamp: `${tradeBlock.timestamp}.000000000` };
  const receipt = {
    hash, result: 'SUCCESS', block_number: '1000', block_hash: tradeBlock.hash,
    timestamp: `${tradeBlock.timestamp}.000000000`, to: routerAddress, contract_id: market.venue.router,
    from: market.trader.wallet, logs: [log],
  };
  return { receipt, poolLog: log };
}

function pool() {
  return {
    source: 'hedera-rpc', block: decisionBlock, token0: base, token1: quoteToken, fee: 3000,
    sqrtPriceX96: sqrtPriceX96.toString(), tick: -220, liquidity: '865229109',
  };
}

function custody(overrides = {}) {
  return {
    source: 'hedera-rpc:position-manager', vault, serial: '530', token0: base, token1: quoteToken,
    fee: 3000, lower: -660, upper: 180, liquidity: '226231396', asOf: decisionBlock, ...overrides,
  };
}

function quote(overrides = {}) {
  const terms = [base, quoteToken, 3000, market.trader.wallet, decisionAt + 120, 500000n, 482517n, 0n];
  return {
    source: 'saucerswap-v2-quote', block: decisionBlock.number, observedAt: decisionAt,
    snapshot: `${decisionBlock.hash}:500000`, sizeBaseUnits: '500000', amountIn: '500000',
    amountOut: '487391', minimumOut: '482517', tokenIn: base, tokenOut: quoteToken, fee: 3000,
    recipient: market.trader.wallet, deadline: decisionAt + 120, priceBaseUnits: '97478200',
    calldata: routerAbi.encodeFunctionData('exactInputSingle', [terms]), ...overrides,
  };
}

function reference(overrides = {}) {
  return { source: market.reference.source, kind: 'benchmark', priceBaseUnits: '99985000',
    observedAt: decisionAt, observationKind: 'provider-timestamp',
    snapshot: 'kraken:USDCUSD:2026-12-05T13:35:42.000Z', ...overrides };
}

function snapshot(overrides = {}) {
  const { receipt, poolLog } = evidence();
  return buildDecisionSnapshot({
    decisionId, owner, vault, market, receipt, poolLog, pool: pool(), custody: custody(), quote: quote(),
    reference: reference(), decisionBlock, now: decisionAt, ...overrides,
  });
}

test('a successful swap, verified pool log, custody and quote bind to one stable snapshot', () => {
  const first = snapshot();
  assert.equal(first.status, 'READY');
  assert.equal(first.reason, null);
  assert.equal(first.triggerBlock.number, '1000');
  assert.equal(first.decisionBlock.number, '1100');
  assert.equal(first.custody.serial, '530');
  assert.equal(first.quote.price, '0.97478200');
  assert.equal(first.reference.price, '0.99985000');
  assert.equal(first.digest.length, 64);
  assert.equal(verifySnapshotDigest(first), true);

  const second = snapshot();
  assert.equal(second.digest, first.digest, 'The same evidence must produce the same digest');
  const rebound = { ...first, decisionId: `desk:${'b'.repeat(64)}` };
  assert.equal(verifySnapshotDigest(rebound), true, 'The owner-scoped decision ID is bound outside the evidence digest');
  const changed = snapshot({ quote: quote({ amountOut: '487392' }) });
  assert.notEqual(changed.digest, first.digest);
});

test('a missing or unindexed pool log produces an attributable hold', () => {
  const missing = snapshot({ poolLog: null });
  assert.equal(missing.status, 'HOLD');
  assert.equal(missing.eligible, false);
  assert.equal(missing.reason, 'SWAP_RECEIPT');
  assert.match(missing.blockers[0].detail, /pool log/i);
});

test('mismatched custody is rejected at the pinned block', () => {
  const result = snapshot({ custody: custody({ vault: market.vault.ownerAddress }) });
  assert.equal(result.status, 'HOLD');
  assert.equal(result.reason, 'CUSTODY_MISMATCH');
});

test('stale, future or divergent references hold before sizing', () => {
  assert.equal(snapshot({ reference: reference({ observedAt: decisionAt - 121 }) }).reason, 'REFERENCE_AGE');
  assert.equal(snapshot({ reference: reference({ observedAt: decisionAt + 10 }) }).reason, 'REFERENCE_AGE');
  assert.equal(snapshot({ reference: reference({ priceBaseUnits: '90000000' }) }).reason, 'MARK_DIVERGENCE');
});

test('an inconsistent quote block, expired quote or old decision block holds', () => {
  assert.equal(snapshot({ quote: quote({ block: '999' }) }).reason, 'QUOTE_MISMATCH');
  assert.equal(snapshot({ quote: quote({ deadline: decisionAt + 5, calldata: null }) }).reason, 'QUOTE_EXPIRED');
  const old = { ...decisionBlock, timestamp: String(decisionAt - 500) };
  assert.equal(snapshot({ decisionBlock: old, pool: { ...pool(), block: old }, custody: custody({ asOf: old }) }).reason, 'BLOCK_AGE');
});

test('provider observation time and fetch time are separate and bound', () => {
  const withTimes = snapshot({
    quote: quote({ fetchedAt: decisionAt + 2 }),
    reference: reference({ fetchedAt: decisionAt + 3 }),
  });
  assert.equal(withTimes.status, 'READY');
  assert.equal(withTimes.quote.observedAt, decisionAt);
  assert.equal(withTimes.quote.fetchedAt, decisionAt + 2);
  assert.equal(withTimes.reference.observedAt, decisionAt);
  assert.equal(withTimes.reference.fetchedAt, decisionAt + 3);
  assert.equal(withTimes.provenance.quote.fetchedAt, decisionAt + 2);
  assert.equal(withTimes.provenance.reference.observationKind, 'provider-timestamp');
  assert.equal(withTimes.reference.observationKind, 'provider-timestamp');
  assert.equal(verifySnapshotDigest(withTimes), true);
  const backwards = snapshot({ quote: quote({ fetchedAt: decisionAt - 10 }) });
  assert.equal(backwards.status, 'HOLD');
  assert.equal(backwards.reason, 'QUOTE_MISMATCH');
});

test('the swap receipt and log are bound to the verified pool and transaction', () => {
  const { receipt, poolLog } = evidence();
  const trade = readSwapEvidence({ receipt, poolLog, market });
  assert.equal(trade.hash, hash);
  assert.equal(trade.pool, market.venue.pool);
  assert.equal(trade.input.symbol, 'mmrUSDC');
  assert.equal(trade.output.symbol, 'mmrUSD');
  assert.equal(trade.price, '0.97827422');
  assert.equal(SWAP_TOPIC, swapAbi.getEvent('Swap').topicHash);
  assert.throws(() => readSwapEvidence({ receipt, poolLog: { ...poolLog, address: market.venue.factoryAddress }, market }), /verified pool/);
  assert.throws(() => readSwapEvidence({ receipt, poolLog: { ...poolLog, transaction_hash: `0x${'4'.repeat(64)}` }, market }), /different transaction/);
  assert.throws(() => readSwapEvidence({ receipt, poolLog: { ...poolLog, data: '0x' }, market }), /not present/);
});
