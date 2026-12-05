import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePrice, priceForSqrt, sqrtPriceFor } from '../pool-price.mjs';
import {
  expectedQuoteOutput, hederaAddress, marketDigest, qualifyHederaMarket, quotePriceBaseUnits,
  readCustody, REJECTED_WHBAR_POOL, resolveMarketConfig, validateMarketConfig, VERIFIED_MARKET,
} from '../hedera-market.mjs';

const config = VERIFIED_MARKET;
const decisionAt = 1_800_000_000;
const block = { number: '43963904', hash: `0x${'a'.repeat(64)}`, timestamp: String(decisionAt - 10) };
const baseAddress = hederaAddress(config.base.id);
const quoteAddress = hederaAddress(config.quote.id);
const vaultAddress = hederaAddress(config.vault.id);
const sqrtPriceX96 = sqrtPriceFor(parsePrice('0.9998'), config.baseIsToken0);
const poolPrice = priceForSqrt(sqrtPriceX96, config.baseIsToken0);

function records() {
  const contract = (id, address) => ({ contract_id: id, evm_address: address, deleted: false });
  return new Map([
    [`contracts/${config.venue.factory}`, contract(config.venue.factory, config.venue.factoryAddress)],
    [`contracts/${config.venue.router}`, contract(config.venue.router, config.venue.routerAddress)],
    [`contracts/${config.venue.positionManager}`, contract(config.venue.positionManager, config.venue.positionManagerAddress)],
    [`tokens/${config.venue.positionNft}`, { token_id: config.venue.positionNft, decimals: '0', symbol: 'MMLP', deleted: false }],
    [`contracts/${config.venue.pool}`, contract(config.venue.pool, config.venue.poolAddress)],
    [`contracts/${config.vault.id}`, contract(config.vault.id, vaultAddress)],
    [`tokens/${config.base.id}`, { token_id: config.base.id, decimals: String(config.base.decimals), symbol: config.base.symbol, deleted: false }],
    [`tokens/${config.quote.id}`, { token_id: config.quote.id, decimals: String(config.quote.decimals), symbol: config.quote.symbol, deleted: false }],
    [`accounts/${config.vault.owner}`, { account: config.vault.owner, evm_address: config.vault.ownerAddress, deleted: false }],
    [`accounts/${config.vault.executor}`, { account: config.vault.executor, evm_address: config.vault.executorAddress, deleted: false }],
    [`tokens/${config.venue.positionNft}/nfts/530`, { token_id: config.venue.positionNft, serial_number: 530, account_id: config.vault.id, deleted: false }],
  ]);
}

function reader(overrides = {}) {
  const pool = {
    token0: [baseAddress], token1: [quoteAddress], fee: [BigInt(config.venue.fee)],
    tickSpacing: [BigInt(config.venue.tickSpacing)], slot0: [sqrtPriceX96, -220n, 0n, 0n, 0n, 0n, true],
    liquidity: [865229109n],
  };
  const vault = {
    owner: [config.vault.ownerAddress], executor: [config.vault.executorAddress],
    token0: [baseAddress], token1: [quoteAddress],
    positionNft: [config.venue.positionNftAddress], positionManager: [config.venue.positionManagerAddress],
    withdrawOnly: [false], heartbeatDeadline: [BigInt(decisionAt + 600)],
    mandate: [true, false, 6000n, -887220n, 887220n, 200000000n, 2n, BigInt(decisionAt + 7200)],
    reductionNonce: [7n],
  };
  return async (address, abi, name, args = [], extra = {}, at = block) => {
    if (overrides[name]) return overrides[name]({ address, args, at });
    if (address.toLowerCase() === config.venue.poolAddress.toLowerCase()) return pool[name];
    if (address.toLowerCase() === config.venue.factoryAddress.toLowerCase() && name === 'getPool') return [config.venue.poolAddress];
    if (address.toLowerCase() === vaultAddress.toLowerCase()) return vault[name];
    if (address.toLowerCase() === config.venue.positionNftAddress.toLowerCase() && name === 'ownerOf') return [vaultAddress];
    if (address.toLowerCase() === config.venue.positionManagerAddress.toLowerCase() && name === 'positions') {
      return [baseAddress, quoteAddress, BigInt(config.venue.fee), -660n, 180n, 226231396n, 0n, 0n, 0n, 0n];
    }
    throw new Error(`Unexpected read ${name} at ${address}`);
  };
}

function query(map = records()) {
  return async (path) => map.get(path) ?? null;
}

function quote(overrides = {}) {
  const amountOut = 499400n;
  return {
    source: 'saucerswap-v2-quote', block: block.number, observedAt: decisionAt,
    snapshot: `${block.hash}:500000`, sizeBaseUnits: config.quoteSizeBaseUnits,
    amountIn: BigInt(config.quoteSizeBaseUnits), amountOut, minimumOut: 494406n,
    tokenIn: baseAddress, tokenOut: quoteAddress, fee: config.venue.fee,
    recipient: config.trader.wallet, deadline: decisionAt + 120,
    priceBaseUnits: quotePriceBaseUnits({ amountIn: config.quoteSizeBaseUnits, amountOut,
      baseDecimals: config.base.decimals, quoteDecimals: config.quote.decimals }).toString(),
    maxHbarFeeTinybars: '100000000',
    ...overrides,
  };
}

const reference = {
  source: config.reference.source, kind: 'benchmark', priceBaseUnits: '99980000',
  observedAt: decisionAt, observationKind: 'provider-timestamp',
  snapshot: 'kraken:USDCUSD:2026-12-05T13:24:25Z',
};
const providerConfig = {
  ...config,
  reference: { source: 'test:exact-pair', kind: 'provider-feed', mapping: 'Exact test assets' },
};
const providerReference = { ...reference, ...providerConfig.reference, snapshot: 'test:exact-pair:1' };

function qualified(overrides = {}) {
  return {
    config, resolved: {
      status: 'resolved', marketId: config.id, block, pool: {
        id: config.venue.pool, address: config.venue.poolAddress, fee: config.venue.fee,
        token0: baseAddress, token1: quoteAddress, liquidity: '865229109',
        priceBaseUnits: poolPrice.toString(), price: priceForSqrt(sqrtPriceX96, true).toString(), tick: -220,
      },
      vault: { ownerVerified: true, executorVerified: true, withdrawOnly: false, heartbeatDeadline: String(decisionAt + 600),
        reductionNonce: '7', mandate: { active: true, autoReduce: true, maxReductionBps: 6000,
          maxHbarFee: '200000000', expiry: decisionAt + 7200 } },
    },
    custody: {
      serial: '530', holder: vaultAddress, vault: vaultAddress, token0: baseAddress, token1: quoteAddress,
      fee: config.venue.fee, lower: -660, upper: 180, liquidity: '226231396',
    },
    quote: quote(), reference, decisionAt, now: decisionAt,
    ...overrides,
  };
}

test('the verified market resolves the exact factory, pool, tokens, vault and executor', async () => {
  const resolved = await resolveMarketConfig({ config, readCall: reader(), query: query(), block });
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.marketId, config.id);
  assert.equal(resolved.marketDigest, marketDigest(config));
  assert.deepEqual(resolved.checks, ['VENUE_RECORDS', 'TOKEN_RECORDS', 'POOL_AND_VAULT']);
  assert.equal(resolved.pool.fee, 3000);
  assert.equal(resolved.pool.address, config.venue.poolAddress);
  assert.equal(resolved.vault.withdrawOnly, false);
});

test('a mismatched token, pool, reference or custody is rejected', async () => {
  assert.throws(() => validateMarketConfig({ ...config, base: { ...config.base, id: '0.0.1' }, quote: { ...config.quote, id: '0.0.1' } }), /TOKEN_MISMATCH/);
  assert.throws(() => validateMarketConfig({ ...config, venue: { ...config.venue, fee: 999 } }), /POOL_MISMATCH/);
  assert.throws(() => validateMarketConfig({ ...config, reference: { ...config.reference, source: '' } }), /REFERENCE_MISMATCH/);

  const changedToken = reader({ token0: () => [quoteAddress] });
  await assert.rejects(resolveMarketConfig({ config, readCall: changedToken, query: query(), block }), /POOL_MISMATCH/);
  const changedPool = async (address, abi, name, args = [], extra = {}, at = block) =>
    name === 'getPool' ? [config.venue.factoryAddress] : reader()(address, abi, name, args, extra, at);
  await assert.rejects(resolveMarketConfig({ config, readCall: changedPool, query: query(), block }), /POOL_MISMATCH/);
  const changedReference = qualifyHederaMarket(qualified({ reference: { ...reference, priceBaseUnits: '50000000' } }));
  assert.equal(changedReference.status, 'HOLD');
  assert.equal(changedReference.reason, 'MARK_DIVERGENCE');
  for (const invalidReference of [{ ...reference, source: 'other:pair' }, { ...reference, kind: 'provider-feed' }]) {
    assert.equal(qualifyHederaMarket(qualified({ reference: invalidReference })).reason, 'REFERENCE_MISMATCH');
  }
  const changedCustody = qualifyHederaMarket(qualified({ custody: { ...qualified().custody, holder: config.vault.ownerAddress } }));
  assert.equal(changedCustody.reason, 'CUSTODY_MISMATCH');
});

test('the executable quote and custody are pinned to the resolved block', async () => {
  const resolved = await resolveMarketConfig({ config, readCall: reader(), query: query(), block });
  const custody = await readCustody({ config, serial: '530', readCall: reader(), query: query(), block });
  const result = qualifyHederaMarket({ config, resolved, custody, quote: quote(), reference, decisionAt });
  assert.equal(result.status, 'QUALIFIED');
  assert.equal(result.executionReady, false);
  assert.equal(result.executionReason, 'REFERENCE_READ_ONLY');
  assert.equal(result.reason, null);
  assert.equal(result.pool.price, '0.99979999');
  assert.equal(result.custody.serial, '530');
  assert.equal(String(result.quote.amountOut), '499400');
  assert.equal(result.snapshot.length, 64);
  assert.equal(qualifyHederaMarket({ config, resolved, custody, quote: quote({ block: '100' }), reference, decisionAt }).reason, 'BLOCK_MISMATCH');
});

test('stale or future references, a wide quote and an inactive vault hold action', () => {
  assert.equal(qualifyHederaMarket(qualified({ reference: { ...reference, observedAt: decisionAt - 121 } })).reason, 'REFERENCE_AGE');
  assert.equal(qualifyHederaMarket(qualified({ reference: { ...reference, observedAt: decisionAt + 1 } })).reason, 'REFERENCE_AGE');
  assert.equal(qualifyHederaMarket(qualified({ reference: { ...reference, observationKind: 'fetch-time' } })).reason,
    'REFERENCE_TIMESTAMP');
  const wide = qualifyHederaMarket(qualified({ quote: quote({ amountOut: 490000n, minimumOut: 485000n }) }));
  assert.equal(wide.reason, 'QUOTE_IMPACT');
  const paused = qualified({ config: providerConfig, reference: providerReference });
  paused.resolved.vault.withdrawOnly = true;
  const blocked = qualifyHederaMarket(paused);
  assert.equal(blocked.status, 'QUALIFIED');
  assert.equal(blocked.executionReady, false);
  assert.equal(blocked.executionReason, 'HEARTBEAT_INACTIVE');
  const unmetered = qualified({ config: providerConfig, reference: providerReference });
  unmetered.resolved.vault.mandate = { ...unmetered.resolved.vault.mandate, active: false };
  unmetered.resolved.vault.mandateStatus = 'available';
  const absent = qualifyHederaMarket(unmetered);
  assert.equal(absent.status, 'QUALIFIED');
  assert.equal(absent.executionReady, false);
  assert.equal(absent.executionReason, 'MANDATE_INACTIVE');
  const explicit = qualified({ config: providerConfig, reference: providerReference });
  explicit.resolved.vault.mandate = null;
  explicit.resolved.vault.mandateStatus = 'unavailable';
  const explicitResult = qualifyHederaMarket(explicit);
  assert.equal(explicitResult.executionReady, true, 'the deployed vault may use explicit owner approval without a standing mandate');
  assert.ok(explicitResult.checks.includes('EXPLICIT_OWNER_APPROVAL'));
});

test('an inactive heartbeat does not conceal a read-only market reference', () => {
  const input = qualified();
  input.resolved.vault.withdrawOnly = true;
  const result = qualifyHederaMarket(input);
  assert.equal(result.status, 'QUALIFIED');
  assert.equal(result.executionReady, false);
  assert.equal(result.executionReason, 'REFERENCE_READ_ONLY');
  assert.deepEqual(result.executionBlockers.map(({ code }) => code), ['REFERENCE_READ_ONLY', 'HEARTBEAT_INACTIVE']);
});

test('a vault without the standing mandate getter uses explicit owner approval', async () => {
  const readCall = reader({ mandate: () => { throw new Error('execution reverted: CONTRACT_REVERT_EXECUTED'); } });
  const resolved = await resolveMarketConfig({ config: providerConfig, readCall, query: query(), block });
  assert.equal(resolved.vault.mandateStatus, 'unavailable');
  assert.equal(resolved.vault.authorization, 'owner-explicit-approval');
  assert.equal(resolved.vault.mandate, null);
  const result = qualifyHederaMarket({ config: providerConfig, resolved, custody: qualified().custody, quote: quote(),
    reference: providerReference, decisionAt });
  assert.equal(result.status, 'QUALIFIED');
  assert.equal(result.executionReady, true);
  assert.ok(result.checks.includes('EXPLICIT_OWNER_APPROVAL'));
});

test('an RPC failure reading the mandate is not treated as an absent getter', async () => {
  const readCall = reader({ mandate: () => { throw new Error('relay timeout'); } });
  await assert.rejects(resolveMarketConfig({ config, readCall, query: query(), block }), /relay timeout/);
});

test('the rejected WHBAR candidate is documented and quote math is normalized', () => {
  assert.equal(REJECTED_WHBAR_POOL.id, '0.0.9283328');
  assert.match(REJECTED_WHBAR_POOL.reason, /1\.78 USDC/);
  assert.equal(expectedQuoteOutput({ sizeBaseUnits: '500000', priceBaseUnits: '99980000', baseDecimals: 6, quoteDecimals: 6 }), 499900n);
  assert.equal(quotePriceBaseUnits({ amountIn: 500000n, amountOut: 499400n, baseDecimals: 6, quoteDecimals: 6 }), 99880000n);
});
