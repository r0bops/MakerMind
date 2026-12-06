#!/usr/bin/env node
// Read-only qualification for the Hedera testnet market used by the live
// decision path. It resolves the exact venue identities, checks the funded vault
// position, quotes the configured trade size through the SaucerSwap router, and
// validates the executable quote against Kraken's independent USDC/USD reference.
//
//   node packages/decision/qualify-hedera-market.mjs [report.json]
//
// No private key is read. The command exits non-zero only when the market gate
// fails; an inactive vault heartbeat is reported separately as an owner action.
import { writeFileSync } from 'node:fs';
import { Interface, formatUnits } from 'ethers';
import { checkWhbarReference } from './check-whbar-reference.mjs';
import { discoverReferenceVenues } from './hedera-reference-venues.mjs';
import { readKrakenTrade } from './kraken-trade.mjs';
import marketFixture from './fixtures/hedera-depeg-market-run.json' with { type: 'json' };
import { formatRaw } from './uniswap-math.mjs';
import { formatPrice } from './pool-price.mjs';
import { validatePriceMark } from './price-mark.mjs';
import { hederaAddress, marketDigest, qualifyHederaMarket, quotePriceBaseUnits, readCustody,
  resolveMarketConfig, REJECTED_WHBAR_POOL, VERIFIED_MARKET } from './hedera-market.mjs';
import { call, hexAddress, mirror, rpc } from './testnet-market-replay.mjs';
import { readDemoPositionsAt } from './hedera-demo-position.mjs';

const ROUTER_ABI = new Interface([
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)',
]);
const POOL_ABI = new Interface([
  'function slot0() view returns(uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function token0() view returns(address)',
  'function token1() view returns(address)',
  'function fee() view returns(uint24)',
]);
const TOKEN_ABI = new Interface([
  'function balanceOf(address) view returns(uint256)',
  'function decimals() view returns(uint8)',
]);
const iso = (seconds) => new Date(Number(seconds) * 1000).toISOString();
const must = (condition, message) => { if (!condition) throw new Error(message); };

function referenceFrom(quote) {
  return {
    source: VERIFIED_MARKET.reference.source,
    kind: VERIFIED_MARKET.reference.kind,
    mapping: VERIFIED_MARKET.reference.mapping,
    pair: 'USDC/USD',
    ...quote,
  };
}

async function whbarSpotCheck(block, usdc) {
  const [slot0, token0, token1, fee, hbar] = await Promise.all([
    call(REJECTED_WHBAR_POOL.address, POOL_ABI, 'slot0', [], {}, block.number),
    call(REJECTED_WHBAR_POOL.address, POOL_ABI, 'token0', [], {}, block.number),
    call(REJECTED_WHBAR_POOL.address, POOL_ABI, 'token1', [], {}, block.number),
    call(REJECTED_WHBAR_POOL.address, POOL_ABI, 'fee', [], {}, block.number),
    readKrakenTrade('HBARUSD'),
  ]);
  const usdcAddress = hexAddress('0.0.5449').toLowerCase();
  const whbarAddress = hexAddress('0.0.15058').toLowerCase();
  const addresses = [token0[0].toLowerCase(), token1[0].toLowerCase()];
  must(addresses.includes(usdcAddress) && addresses.includes(whbarAddress) && Number(fee[0]) === REJECTED_WHBAR_POOL.fee,
    'WHBAR candidate pool tokens or fee differ from the registered pair');
  const [decimals0, decimals1] = await Promise.all(addresses.map(address =>
    call(address, TOKEN_ABI, 'decimals', [], {}, block.number)));
  const token0IsUsdc = addresses[0] === usdcAddress;
  must(Number(decimals0[0]) === (token0IsUsdc ? 6 : 8) && Number(decimals1[0]) === (token0IsUsdc ? 8 : 6),
    'WHBAR candidate pool token decimals differ from the registered pair');
  const sqrtSquared = slot0[0] ** 2n;
  const q192 = 1n << 192n;
  const scale = 100_000_000n;
  // One WHBAR has 100 times as many base units as one USDC.
  const price = token0IsUsdc ? q192 * scale * 100n / sqrtSquared : sqrtSquared * scale * 100n / q192;
  const referencePrice = BigInt(hbar.priceBaseUnits) * scale / BigInt(usdc.priceBaseUnits);
  const reference = { source: 'kraken:HBARUSD/USDCUSD', decimals: 8, priceBaseUnits: String(referencePrice),
    snapshot: hbar.snapshot + '/' + usdc.snapshot, observedAt: Math.min(hbar.observedAt, usdc.observedAt) };
  const gate = validatePriceMark({ mark: { source: 'saucerswap-spot', decimals: 8, snapshot: block.hash,
    observedAt: Number(BigInt(block.timestamp)), priceBaseUnits: String(price) }, reference,
    decisionAt: Math.floor(Date.now() / 1000), policy: { source: 'saucerswap-spot', decimals: 8,
      maxAgeSeconds: VERIFIED_MARKET.policy.maxReferenceAgeSeconds, maxDivergenceBps: VERIFIED_MARKET.policy.maxDivergenceBps } });
  return { id: REJECTED_WHBAR_POOL.id, address: REJECTED_WHBAR_POOL.address, pair: 'USDC/WHBAR',
    block: String(BigInt(block.number)), observedAt: iso(block.timestamp), token0: token0[0], token1: token1[0], fee: Number(fee[0]),
    observedUsdcPerWhbar: formatPrice(price), referenceUsdPerHbar: hbar.price, referenceUsdcPerWhbar: formatPrice(referencePrice),
    reference: { ...reference, hbar, usdc }, gate, verdict: gate.valid ? 'REQUIRES_SIZE_QUOTE_AND_CUSTODY' : 'REJECTED',
  };
}

async function main() {
  const [chain, head] = await Promise.all([rpc('eth_chainId', []), rpc('eth_getBlockByNumber', ['latest', false])]);
  must(chain === '0x128', 'Hedera testnet (chain 296) is required');
  must(head?.number && head?.hash && head?.timestamp, 'Hedera testnet did not return a complete head block');
  const block = { number: head.number, hash: head.hash, timestamp: head.timestamp };
  const config = VERIFIED_MARKET;

  const [usdc, resolved, demo, gasPrice, balance, whbarUsdcCandidate, referenceVenues] = await Promise.all([
    readKrakenTrade('USDCUSD'), resolveMarketConfig({ config, readCall: call, query: mirror, block }),
    readDemoPositionsAt({ ...head, timestamp: head.timestamp }, { poolSlot: null }),
    rpc('eth_gasPrice', []), rpc('eth_getBalance', [config.trader.wallet, 'latest']),
    checkWhbarReference(block).catch(error => ({ status: 'unavailable', reason: error.message })),
    discoverReferenceVenues(block, call).catch(error => ({ status: 'unavailable', reason: error.message })),
  ]);
  const active = demo.positions?.[0];
  must(demo.status === 'live' && active, `The funded vault position is ${demo.status}; a live custody read is required`);
  const custody = await readCustody({ config, serial: active.serial, readCall: call, query: mirror, block });
  const tokenBalance = (token, address) => call(token, TOKEN_ABI, 'balanceOf', [address], {}, head.number);
  const [ownerBase, ownerQuote, vaultBase, vaultQuote] = await Promise.all([
    tokenBalance(hederaAddress(config.base.id), config.vault.ownerAddress),
    tokenBalance(hederaAddress(config.quote.id), config.vault.ownerAddress),
    tokenBalance(hederaAddress(config.base.id), hederaAddress(config.vault.id)),
    tokenBalance(hederaAddress(config.quote.id), hederaAddress(config.vault.id)),
  ]);

  const deadline = BigInt(head.timestamp) + 120n;
  const terms = [hederaAddress(config.base.id), hederaAddress(config.quote.id), config.venue.fee,
    config.trader.wallet, deadline, BigInt(config.quoteSizeBaseUnits), 0n, 0n];
  const [amountOut] = await call(config.venue.routerAddress, ROUTER_ABI, 'exactInputSingle', [terms],
    { from: config.trader.wallet }, head.number);
  must(amountOut > 0n, 'The SaucerSwap router returned no output for the configured size');
  const minimumOut = amountOut * 99n / 100n;
  terms[6] = minimumOut;
  const quote = {
    source: 'saucerswap-v2-quote',
    venue: 'SaucerSwap V2',
    router: config.venue.router,
    routerAddress: config.venue.routerAddress,
    pool: config.venue.pool,
    poolAddress: config.venue.poolAddress,
    block: String(BigInt(head.number)),
    blockHash: head.hash,
    observedAt: Number(head.timestamp),
    fetchedAt: Math.floor(Date.now() / 1000),
    observationKind: 'provider-timestamp',
    snapshot: `${head.hash}:${config.quoteSizeBaseUnits}`,
    sizeBaseUnits: config.quoteSizeBaseUnits,
    amountIn: config.quoteSizeBaseUnits,
    amountOut: amountOut.toString(),
    amountOutFormatted: formatRaw(amountOut, config.quote.decimals),
    minimumOut: minimumOut.toString(),
    minimumOutFormatted: formatRaw(minimumOut, config.quote.decimals),
    tokenIn: hederaAddress(config.base.id),
    tokenOut: hederaAddress(config.quote.id),
    fee: config.venue.fee,
    recipient: config.trader.wallet,
    deadline: Number(deadline),
    priceBaseUnits: quotePriceBaseUnits({ amountIn: BigInt(config.quoteSizeBaseUnits), amountOut,
      baseDecimals: config.base.decimals, quoteDecimals: config.quote.decimals }).toString(),
    price: formatPrice(quotePriceBaseUnits({ amountIn: BigInt(config.quoteSizeBaseUnits), amountOut,
      baseDecimals: config.base.decimals, quoteDecimals: config.quote.decimals })),
    calldata: ROUTER_ABI.encodeFunctionData('exactInputSingle', [terms]),
    maxHbarFeeTinybars: (BigInt(gasPrice) * 2_600_000n / 10_000_000_000n).toString(),
    gas: '2600000',
    gasPriceWei: BigInt(gasPrice).toString(),
    traderBalanceWei: BigInt(balance).toString(),
  };
  const reference = referenceFrom(usdc);
  const decisionAt = Math.floor(Date.now() / 1000);
  const qualification = qualifyHederaMarket({ config, resolved, custody, quote, reference, decisionAt, now: decisionAt });
  const whbar = await whbarSpotCheck(block, usdc).catch(error => ({
    id: REJECTED_WHBAR_POOL.id, verdict: 'UNAVAILABLE', reason: error.message,
  }));
  const report = {
    schemaVersion: 1,
    evidenceClass: 'live-read',
    network: { name: 'Hedera testnet', chainId: 296, mirror: 'https://testnet.mirrornode.hedera.com/api/v1',
      rpc: 'https://testnet.hashio.io/api' },
    capturedAt: new Date().toISOString(),
    market: { id: config.id, digest: marketDigest(config), config },
    block: { number: String(BigInt(head.number)), hash: head.hash, timestamp: iso(head.timestamp) },
    reference,
    resolved,
    custody: {
      ...custody,
      amounts: active.amounts,
      inRange: active.inRange,
      transaction: active.transaction,
      asOf: demo.asOf,
    },
    quote,
    balances: {
      owner: { mmrUSDC: formatRaw(ownerBase[0], config.base.decimals), mmrUSD: formatRaw(ownerQuote[0], config.quote.decimals),
        raw: { mmrUSDC: ownerBase[0].toString(), mmrUSD: ownerQuote[0].toString() } },
      vault: { mmrUSDC: formatRaw(vaultBase[0], config.base.decimals), mmrUSD: formatRaw(vaultQuote[0], config.quote.decimals),
        raw: { mmrUSDC: vaultBase[0].toString(), mmrUSD: vaultQuote[0].toString() } },
      refundable: { mmrUSDC: formatRaw(ownerBase[0], config.base.decimals), mmrUSD: formatRaw(ownerQuote[0], config.quote.decimals),
        note: 'Owner-held test tokens remain outside the vault and are recoverable without the executor.' },
    },
    seeding: {
      poolCreation: marketFixture.creation,
      poolMint: marketFixture.mint,
      positionMint: active.transaction,
      positionMintUrl: active.transaction ? `https://hashscan.io/testnet/transaction/${active.transaction}` : null,
      pool: config.venue.pool,
      positionSerial: active.serial,
    },
    fee: {
      gas: quote.gas, gasPriceWei: quote.gasPriceWei,
      maxHbarFeeTinybars: quote.maxHbarFeeTinybars,
      traderBalanceWei: quote.traderBalanceWei,
      traderBalanceHbar: formatUnits(BigInt(balance), 18),
      budgetTinybars: config.maxHbarFeeTinybars,
      gasBudgetHbar: formatUnits(BigInt(config.maxHbarFeeTinybars) * 10_000_000_000n, 18),
    },
    qualification,
    referenceVenues,
    whbarCandidate: whbar,
    whbarUsdcCandidate,
    rejected: whbar.verdict === 'REJECTED' ? whbar : null,
    checks: {
      marketEligible: qualification.eligible,
      executionReady: qualification.executionReady,
      ownerAction: qualification.executionReason === 'HEARTBEAT_INACTIVE'
        ? { required: true, action: 'startHeartbeat(600)', from: config.vault.owner, to: hederaAddress(config.vault.id),
          note: 'The funded position stays in owner custody. The owner re-arms the vault before the restricted executor can take new risk.' }
        : null,
    },
  };
  const output = process.argv[2];
  if (output) {
    writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { mode: 0o644 });
    console.log(`Wrote ${output}`);
  } else console.log(JSON.stringify(report, null, 2));
  if (!qualification.eligible) {
    console.error(`Market gate failed: ${qualification.reason}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error.status?.toString() ?? error.message);
  process.exitCode = 1;
});
