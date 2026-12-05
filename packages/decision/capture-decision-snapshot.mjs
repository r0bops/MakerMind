#!/usr/bin/env node
// Build a block-pinned decision snapshot from a real Hedera swap receipt.
//
//   node packages/decision/capture-decision-snapshot.mjs <swap-tx-id-or-hash> [--decision-id=desk:...] [--out=path]
//
// The trigger receipt and its pool log are verified against the allowlisted
// market. Pool state, vault custody and a fresh executable quote are read at one
// current decision block. The independent Kraken reference has its own
// observation time. The command is read-only and needs no key.
import { writeFileSync } from 'node:fs';
import { Interface, formatUnits } from 'ethers';
import { buildDecisionSnapshot } from './decision-snapshot.mjs';
import { hederaAddress, qualifyHederaMarket, quotePriceBaseUnits, readCustody,
  resolveMarketConfig, VERIFIED_MARKET } from './hedera-market.mjs';
import { readDemoPositionsAt } from './hedera-demo-position.mjs';
import { formatPrice } from './pool-price.mjs';
import { call, mirror, rpc } from './testnet-market-replay.mjs';

const ROUTER_ABI = new Interface([
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)',
]);
const native = (value) => value.includes('@') ? value.replace('@', '-').replace(/\.(\d{9})$/, '-$1') : value;
const iso = (seconds) => new Date(Number(seconds) * 1000).toISOString();
const must = (condition, message) => { if (!condition) throw new Error(message); };

async function ticker(pair) {
  const response = await fetch(`https://api.kraken.com/0/public/Ticker?pair=${pair}`, { signal: AbortSignal.timeout(8_000),
    headers: { accept: 'application/json', 'user-agent': 'makermind/1.0' } });
  const fetchedAt = Math.floor(Date.now() / 1000);
  must(response.ok, `Kraken returned HTTP ${response.status}`);
  const body = await response.json();
  must(!body?.error?.length, `Kraken error: ${body.error?.join(', ')}`);
  const row = body.result?.[pair] ?? Object.values(body.result ?? {})[0];
  must(row?.a?.[0] && row?.b?.[0], `Kraken returned no ${pair} quote`);
  const scale = 100_000_000n;
  const parse = (text) => {
    const [whole, fraction = ''] = text.split('.');
    return BigInt(whole) * scale + BigInt(fraction.padEnd(8, '0').slice(0, 8));
  };
  const ask = parse(row.a[0]);
  const bid = parse(row.b[0]);
  must(ask >= bid, `Kraken ${pair} ask is below its bid`);
  // Kraken's ticker has no provider observation timestamp. The response time
  // is the observation and is stored separately from the later capture time.
  return { pair, ask, bid, mid: (ask + bid) / 2n, observedAt: fetchedAt, fetchedAt,
    observationKind: 'fetch-time' };
}

async function main() {
  const hash = process.argv[2];
  must(hash && /^0\.0\.\d+@\d{10}\.\d{9}$|^0x[\da-f]{64}$/i.test(hash), 'Pass a Hedera swap transaction ID or hash');
  const decisionId = process.argv.find((arg) => arg.startsWith('--decision-id='))?.slice('--decision-id='.length) ?? null;
  const out = process.argv.find((arg) => arg.startsWith('--out='))?.slice('--out='.length) ?? null;
  const market = VERIFIED_MARKET;

  const receipt = await mirror(`contracts/results/${native(hash)}`);
  must(receipt?.result === 'SUCCESS', 'The swap receipt is not successfully indexed');
  const poolLog = (receipt.logs ?? []).find((log) => log.address?.toLowerCase() === market.venue.poolAddress.toLowerCase() &&
    log.topics?.[0] === new Interface(['event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)']).getEvent('Swap').topicHash);
  must(poolLog, 'The receipt has no verified pool Swap log');

  const [chain, head] = await Promise.all([rpc('eth_chainId', []), rpc('eth_getBlockByNumber', ['latest', false])]);
  must(chain === '0x128' && head?.hash, 'Hedera testnet is required');
  const block = { number: head.number, hash: head.hash, timestamp: head.timestamp };
  const config = market;
  const [resolved, demo, usdc] = await Promise.all([
    resolveMarketConfig({ config, readCall: call, query: mirror, block }),
    readDemoPositionsAt({ ...head, timestamp: head.timestamp }, { poolSlot: null }),
    ticker('USDCUSD'),
  ]);
  const active = demo.positions?.[0];
  must(demo.status === 'live' && active, `The funded vault position is ${demo.status}`);
  const custody = await readCustody({ config, serial: active.serial, readCall: call, query: mirror, block });

  const deadline = BigInt(head.timestamp) + 120n;
  const terms = [hederaAddress(config.base.id), hederaAddress(config.quote.id), config.venue.fee,
    config.trader.wallet, deadline, BigInt(config.quoteSizeBaseUnits), 0n, 0n];
  const [amountOut] = await call(config.venue.routerAddress, ROUTER_ABI, 'exactInputSingle', [terms],
    { from: config.trader.wallet }, head.number);
  must(amountOut > 0n, 'The router returned no output');
  terms[6] = amountOut * 99n / 100n;
  const quoteFetchedAt = Math.floor(Date.now() / 1000);
  const priceBaseUnits = quotePriceBaseUnits({ amountIn: BigInt(config.quoteSizeBaseUnits), amountOut,
    baseDecimals: config.base.decimals, quoteDecimals: config.quote.decimals });
  const quote = {
    source: 'saucerswap-v2-quote', block: String(BigInt(head.number)), observedAt: Number(head.timestamp),
    blockHash: head.hash, fetchedAt: quoteFetchedAt, observationKind: 'provider-timestamp',
    snapshot: `${head.hash}:${config.quoteSizeBaseUnits}`, sizeBaseUnits: config.quoteSizeBaseUnits,
    amountIn: config.quoteSizeBaseUnits, amountOut: amountOut.toString(), minimumOut: terms[6].toString(),
    tokenIn: hederaAddress(config.base.id), tokenOut: hederaAddress(config.quote.id), fee: config.venue.fee,
    recipient: config.trader.wallet, deadline: Number(deadline), priceBaseUnits: priceBaseUnits.toString(),
    calldata: ROUTER_ABI.encodeFunctionData('exactInputSingle', [terms]),
  };
  const reference = {
    source: config.reference.source, kind: config.reference.kind, mapping: config.reference.mapping,
    priceBaseUnits: usdc.mid.toString(), price: formatPrice(usdc.mid), observedAt: usdc.observedAt,
    fetchedAt: usdc.fetchedAt, observationKind: usdc.observationKind,
    snapshot: `kraken:USDCUSD:${iso(usdc.observedAt)}`, url: config.reference.url,
  };
  const decisionAt = Math.floor(Date.now() / 1000);
  const snapshot = buildDecisionSnapshot({
    decisionId, owner: config.vault.owner, vault: config.vault.id, market: config,
    receipt, poolLog: { ...poolLog, block_number: receipt.block_number, block_hash: receipt.block_hash },
    pool: { source: 'hedera-rpc', block, token0: resolved.pool.token0, token1: resolved.pool.token1,
      fee: resolved.pool.fee, sqrtPriceX96: resolved.pool.sqrtPriceX96, tick: resolved.pool.tick,
      liquidity: resolved.pool.liquidity },
    custody: { ...custody, inRange: active.inRange },
    quote, reference, decisionBlock: block, now: decisionAt,
    currentVault: { ...demo, readAt: new Date(decisionAt * 1000).toISOString() },
  });
  const qualification = qualifyHederaMarket({ config, resolved, custody, quote, reference, decisionAt, now: decisionAt });
  const report = {
    schemaVersion: 1,
    evidenceClass: 'live-read',
    capturedAt: new Date(decisionAt * 1000).toISOString(),
    network: { name: 'Hedera testnet', chainId: 296, mirror: 'https://testnet.mirrornode.hedera.com/api/v1',
      rpc: 'https://testnet.hashio.io/api' },
    market: { id: config.id, config },
    trigger: { transactionId: hash, hash: receipt.hash, block: String(BigInt(receipt.block_number)),
      at: iso(Number(String(receipt.timestamp).split('.')[0])) },
    decisionBlock: { number: String(BigInt(block.number)), hash: block.hash, at: iso(block.timestamp) },
    reference,
    quote,
    deadline: { quote: iso(quote.deadline), snapshotExpiresAt: iso(snapshot.expiresAt) },
    digest: snapshot.digest,
    custody: { ...custody, inRange: active.inRange, amounts: active.amounts, transaction: active.transaction },
    currentVault: { status: demo.status, asOf: demo.asOf, readAt: reportTime(decisionAt), positions: demo.positions },
    snapshot,
    qualification: { status: qualification.status, eligible: qualification.eligible,
      executionReady: qualification.executionReady, reason: qualification.reason,
      executionReason: qualification.executionReason, checks: qualification.checks },
    fee: { gasPriceWei: (await rpc('eth_gasPrice', [])).toString(),
      traderBalanceHbar: formatUnits(BigInt(await rpc('eth_getBalance', [config.trader.wallet, 'latest'])), 18) },
  };
  if (out) {
    writeFileSync(out, JSON.stringify(report, null, 2) + '\n', { mode: 0o644 });
    console.log(`Wrote ${out}`);
  } else console.log(JSON.stringify(report, null, 2));
  if (snapshot.status !== 'READY') {
    console.error(`Snapshot gate: ${snapshot.reason}`);
    process.exitCode = 1;
  }
}

function reportTime(seconds) {
  return new Date(seconds * 1000).toISOString();
}

main().catch((error) => {
  console.error(error.status?.toString() ?? error.message);
  process.exitCode = 1;
});
