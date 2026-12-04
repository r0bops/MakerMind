import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import {
  AccountAllowanceApproveTransaction, AccountCreateTransaction, Client, ContractExecuteTransaction, Hbar, PrivateKey,
  TokenAssociateTransaction, TokenCreateTransaction, TokenType, TransactionReceiptQuery,
} from '@hiero-ledger/sdk';
import { Interface, ZeroAddress, toQuantity } from 'ethers';
import { runMarketClock } from './market-clock.mjs';
import { formatPrice, parsePrice, priceForSqrt, priceWithinBps, sqrtPriceFor } from './pool-price.mjs';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const RPC = 'https://testnet.hashio.io/api';
const FACTORY = '0.0.1197038';
const MANAGER = '0.0.1308184';
const POSITION_NFT = '0.0.1310436';
const ROUTER = '0.0.1414040';
const FEE = 3000;
const TOLERANCE = 5n;
const UNIT = 1_000_000n;
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/usdc-depeg-kraken-2023-03.json', import.meta.url), 'utf8'));
const factoryAbi = new Interface(['function getPool(address,address,uint24) view returns (address)',
  'function poolCreateFee() view returns (uint256)', 'function mintFee() view returns (uint256)']);
const managerAbi = new Interface([
  'function multicall(bytes[]) payable returns (bytes[])', 'function refundETH() payable',
  'function createAndInitializePoolIfNecessary(address,address,uint24,uint160) payable returns (address)',
  'function mint((address token0,address token1,uint24 fee,int24 tickLower,int24 tickUpper,uint256 amount0Desired,uint256 amount1Desired,uint256 amount0Min,uint256 amount1Min,address recipient,uint256 deadline)) payable returns (uint256,uint128,uint256,uint256)',
]);
const routerAbi = new Interface([
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)',
]);
const poolAbi = new Interface([
  'function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function liquidity() view returns (uint128)', 'function token0() view returns (address)', 'function token1() view returns (address)',
  'event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)',
]);

const hexAddress = (id) => `0x${BigInt(id.split('.')[2]).toString(16).padStart(40, '0')}`;
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const encodeJSON = (obj) => JSON.stringify(obj, (_, value) => typeof value === 'bigint' ? value.toString() : value, 2);
function read(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return undefined; }
}
function write(path, value) {
  writeFileSync(path, encodeJSON(value) + '\n', { flag: 'wx', mode: 0o600, flush: true });
}

async function mirror(path) {
  const response = await fetch(`${MIRROR}/${path}`, { signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`Mirror Node HTTP ${response.status} for ${path}`);
  return response.json();
}

async function rpc(method, params) {
  const response = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12_000) });
  const result = await response.json();
  if (result.error || result.result === undefined) throw new Error(`${method}: ${result.error?.message ?? 'missing result'}`);
  return result.result;
}

async function call(to, abi, name, args = [], extra = {}, block = 'latest') {
  const result = await rpc('eth_call', [{ to, data: abi.encodeFunctionData(name, args), ...extra }, block]);
  return abi.decodeFunctionResult(name, result);
}

async function until(fn, subject) {
  for (let attempt = 0; attempt < 15; attempt++) {
    const result = await fn();
    if (result) return result;
    await delay(850);
  }
  throw new Error(`Awaiting indexed ${subject}; run again with the same journal`);
}

const txRecord = (id) => mirror(`contracts/results/${id.replace('@', '-').replace(/\.(\d{9})$/, '-$1')}`);

function clientFor(account, key) {
  return Client.forTestnet().setOperator(account, key).setRequestTimeout(30_000).setMaxAttempts(3);
}

async function send(prefix, label, client, build, sign) {
  const path = `${prefix}.${label}.json`;
  let saved = read(path);
  if (!saved) {
    const tx = (await build()).freezeWith(client);
    if (sign) await tx.sign(sign);
    saved = { txId: tx.transactionId.toString() };
    write(path, saved);
    await tx.execute(client);
  }
  const receipt = await new TransactionReceiptQuery().setTransactionId(saved.txId).execute(client);
  return { ...saved, receipt };
}

function execute(contract, data, gas, maxFee, tinybars = 0n) {
  return new ContractExecuteTransaction().setContractId(contract).setFunctionParameters(Buffer.from(data.slice(2), 'hex'))
    .setGas(gas).setMaxTransactionFee(new Hbar(maxFee)).setPayableAmount(Hbar.fromTinybars(tinybars.toString()));
}

async function protocolValue(method, maxValue) {
  const [[tinycents], exchange] = await Promise.all([call(hexAddress(FACTORY), factoryAbi, method), mirror('network/exchangerate')]);
  const numerator = tinycents * BigInt(exchange.current_rate.hbar_equivalent);
  const cents = BigInt(exchange.current_rate.cent_equivalent);
  const value = (numerator + cents - 1n) / cents + 5_000_000n;
  assert(value <= maxValue, `SaucerSwap payable ${method} exceeds the replay budget`);
  return value;
}

async function payerClient() {
  const id = process.env.HEDERA_TESTNET_OPERATOR_ID;
  assert(process.env.HEDERA_NETWORK === 'testnet' && /^0\.0\.\d+$/.test(id), 'A Hedera testnet funding operator is required');
  const secret = process.env.HEDERA_TESTNET_OPERATOR_KEY?.replace(/^0x/, '') ?? '';
  const info = await mirror(`accounts/${id}`);
  const key = info.key._type === 'ED25519' ? PrivateKey.fromStringED25519(secret) : PrivateKey.fromStringECDSA(secret);
  assert(info.key.key === key.publicKey.toStringRaw() && await rpc('eth_chainId', []) === '0x128', 'Testnet payer verification failed');
  return { client: clientFor(id, key), info };
}

export { call, clientFor, execute, hexAddress, mirror, payerClient, protocolValue, read, rpc, send, txRecord, until, write };

async function setup(prefix) {
  const infoFile = `${prefix}.pool.json`;
  if (read(infoFile)) return read(infoFile);
  const { client: payer, info } = await payerClient();
  let replayer;
  try {
    const poolValue = await protocolValue('poolCreateFee', 23_000_000_000n);
    if (!read(`${prefix}.account.json`)) {
      assert(BigInt(info.balance.balance) > poolValue + 11_000_000_000n, 'Testnet payer balance is below the replay setup reserve');
    }
    const keyFile = `${prefix}.secret.json`;
    if (!read(keyFile)) write(keyFile, PrivateKey.generateECDSA().toStringRaw());
    const key = PrivateKey.fromStringECDSA(read(keyFile));
    const { receipt: account } = await send(prefix, 'account', payer, () => new AccountCreateTransaction()
      .setECDSAKeyWithAlias(key.publicKey).setAccountMemo('MakerMind isolated recorded-market replayer')
      .setInitialBalance(new Hbar(42)).setMaxTransactionFee(new Hbar(6)));
    const operator = account.accountId.toString();
    const accountInfo = await until(() => mirror(`accounts/${operator}`), 'replayer account');
    const wallet = accountInfo.evm_address;
    assert(accountInfo.key.key === key.publicKey.toStringRaw(), 'Replayer account key differs from the generated key');
    replayer = clientFor(operator, key);

    const assets = {};
    for (const [side, tokenName, symbol] of [['base', 'MakerMind Replay Mock USDC', 'mmrUSDC'], ['quote', 'MakerMind Replay Mock USD', 'mmrUSD']]) {
      const { receipt } = await send(prefix, side, payer, () => new TokenCreateTransaction().setTokenName(tokenName)
        .setTokenSymbol(symbol).setTokenType(TokenType.FungibleCommon).setTreasuryAccountId(operator)
        .setDecimals(6).setInitialSupply(1_000_000_000).setMaxTransactionFee(new Hbar(30)), key);
      assets[side] = receipt.tokenId.toString();
    }
    const { base, quote } = assets;
    const addresses = [hexAddress(base), hexAddress(quote)].sort();
    const baseIsToken0 = addresses[0] === hexAddress(base);
    const pair = [...addresses, FEE];
    const initial = sqrtPriceFor(parsePrice(FIXTURE.points[0].priceUsdPerUsdc), baseIsToken0);
    const create = managerAbi.encodeFunctionData('multicall', [[
      managerAbi.encodeFunctionData('createAndInitializePoolIfNecessary', [...pair, initial]),
      managerAbi.encodeFunctionData('refundETH'),
    ]]);
    const findPool = async () => (await call(hexAddress(FACTORY), factoryAbi, 'getPool', pair))[0];
    if (!read(`${prefix}.create-pool.json`)) assert(await findPool() === ZeroAddress, 'The isolated replay pair already has a pool');
    const creation = await send(prefix, 'create-pool', payer, () => execute(MANAGER, create, 6_500_000, 15, poolValue));
    const pool = await until(async () => {
      const found = await findPool();
      return found === ZeroAddress ? undefined : found;
    }, 'replay pool');

    await send(prefix, 'associate', replayer, () => new TokenAssociateTransaction().setAccountId(operator)
      .setTokenIds([POSITION_NFT]).setMaxTransactionFee(new Hbar(2)));
    await send(prefix, 'allow', replayer, () => {
      const tx = new AccountAllowanceApproveTransaction().setMaxTransactionFee(new Hbar(8));
      for (const id of [base, quote]) {
        tx.approveTokenAllowance(id, operator, MANAGER, 100 * Number(UNIT));
        tx.approveTokenAllowance(id, operator, ROUTER, 250 * Number(UNIT));
      }
      return tx;
    });
    const mint = await send(prefix, 'mint', replayer, async () => {
      const value = await protocolValue('mintFee', 150_000_000n);
      const data = managerAbi.encodeFunctionData('multicall', [[
        managerAbi.encodeFunctionData('mint', [[...pair, -3600, 3600, 100n * UNIT, 100n * UNIT, 99n * UNIT, 99n * UNIT,
          wallet, Math.floor(Date.now() / 1000) + 180]]), managerAbi.encodeFunctionData('refundETH'),
      ]]);
      return execute(MANAGER, data, 2_500_000, 8, value);
    });
    await until(async () => (await call(pool, poolAbi, 'liquidity'))[0] > 0n, 'seed liquidity');
    const poolRecord = await until(() => mirror(`contracts/${pool}`), 'replay pool ID');
    const result = { mode: FIXTURE.mode, chainId: 296, operator, wallet, base, quote, baseIsToken0, pool,
      poolId: poolRecord.contract_id,
      fee: FEE, creation: creation.txId, mint: mint.txId };
    write(infoFile, result);
    return result;
  } finally {
    replayer?.close();
    payer.close();
  }
}

export async function runTestnetMarket(prefix, speed, { fixture = FIXTURE, poolPrefix = prefix, onCheckpoint } = {}) {
  const setup = read(`${poolPrefix}.pool.json`);
  assert(setup?.mode === FIXTURE.mode && setup.chainId === 296 && setup.fee === FEE, 'Missing isolated testnet replay pool');
  const configPath = `${prefix}.clock.json`;
  const schedule = read(configPath);
  if (!schedule) write(configPath, { fixture: fixture.id, speed, toleranceBps: Number(TOLERANCE) });
  else assert(schedule.fixture === fixture.id && schedule.speed === speed, 'Use the existing journal speed for this trade path');
  const key = PrivateKey.fromStringECDSA(read(`${poolPrefix}.secret.json`));
  const info = await mirror(`accounts/${setup.operator}`);
  const tokens = [hexAddress(setup.base), hexAddress(setup.quote)].sort();
  const [actual0] = await call(setup.pool, poolAbi, 'token0');
  const [actual1] = await call(setup.pool, poolAbi, 'token1');
  const [pool] = await call(hexAddress(FACTORY), factoryAbi, 'getPool', [...tokens, FEE]);
  assert(await rpc('eth_chainId', []) === '0x128' && key.publicKey.toStringRaw() === info.key.key && info.evm_address === setup.wallet &&
    actual0.toLowerCase() === tokens[0] && actual1.toLowerCase() === tokens[1] && pool.toLowerCase() === setup.pool.toLowerCase(),
  'Live chain, replayer wallet, or pool pair differs from the setup');

  const replayer = clientFor(setup.operator, key);
  const outstanding = fixture.points.filter((point) => !read(`${prefix}.price-${point.tradeId}.json`));
  assert(outstanding.length === 0 || outstanding.length === fixture.points.length ||
    fixture.points.slice(-outstanding.length).every((point, i) => point.tradeId === outstanding[i].tradeId),
  'The replay journal contains a gap');
  const previousPoint = fixture.points[fixture.points.length - outstanding.length - 1];
  const previousBlock = previousPoint && read(`${prefix}.price-${previousPoint.tradeId}.json`)?.observationBlock;
  let confirmedBlock = previousBlock && previousBlock !== 'latest' ? BigInt(previousBlock) : 0n;
  const started = performance.now();
  try {
    if (outstanding.length) await runMarketClock({ ...fixture, points: outstanding }, speed, async (point) => {
      const target = parsePrice(point.priceUsdPerUsdc);
      const getSqrtPrice = async (block) => (await call(setup.pool, poolAbi, 'slot0', [], {}, block))[0];
      let observationBlock = await until(async () => {
        const head = await rpc('eth_blockNumber', []);
        return BigInt(head) >= confirmedBlock ? head : null;
      }, 'relay head past the last confirmed checkpoint');
      const beforeSqrt = await getSqrtPrice(observationBlock);
      const before = priceForSqrt(beforeSqrt, setup.baseIsToken0);
      const label = `swap-${point.tradeId}`;
      let txId = null;
      if (read(`${prefix}.${label}.json`) || !priceWithinBps(before, target, TOLERANCE)) {
        const submission = await send(prefix, label, replayer, async () => {
          const limit = sqrtPriceFor(target, setup.baseIsToken0);
          const [input, output] = limit < beforeSqrt ? tokens : tokens.toReversed();
          const params = [input, output, FEE, setup.wallet, Math.floor(Date.now() / 1000) + 90, 40n * UNIT, 0n, limit];
          const [quoted] = await call(hexAddress(ROUTER), routerAbi, 'exactInputSingle', [params], { from: setup.wallet }, observationBlock);
          assert(quoted > 0n, 'The bounded swap has no quoted output');
          params[6] = quoted * 9950n / 10_000n || 1n;
          return execute(ROUTER, routerAbi.encodeFunctionData('exactInputSingle', [params]), 2_600_000, 6);
        });
        txId = submission.txId;
        const settled = await until(() => txRecord(txId), 'swap receipt');
        assert(settled.result === 'SUCCESS', `Unexpected swap status for ${txId}`);
        observationBlock = toQuantity(settled.block_number);
      }
      confirmedBlock = BigInt(observationBlock);
      const observed = priceForSqrt(await getSqrtPrice(observationBlock), setup.baseIsToken0);
      const withinTolerance = priceWithinBps(observed, target, TOLERANCE);
      const checkpoint = { tradeId: point.tradeId, observed: formatPrice(observed), target: point.priceUsdPerUsdc,
        withinTolerance, txId, observationBlock, elapsedMs: Math.round(performance.now() - started) };
      console.log(`${point.tradeId} ${point.priceUsdPerUsdc} -> ${formatPrice(observed)} ${withinTolerance ? 'within' : 'outside'} tolerance`);
      assert(withinTolerance, `Replay target was outside ${TOLERANCE} bps; see journal for ${point.tradeId}`);
      await onCheckpoint?.(point, checkpoint);
      write(`${prefix}.price-${point.tradeId}.json`, checkpoint);
    });
    const prices = fixture.points.map((point) => read(`${prefix}.price-${point.tradeId}.json`));
    const complete = { ...setup, fixture: fixture.id, speed, toleranceBps: Number(TOLERANCE), prices };
    if (!read(`${prefix}.result.json`)) write(`${prefix}.result.json`, complete);
    assert(prices.every(({ withinTolerance }) => withinTolerance), 'Recorded replay contains a failed price checkpoint');
    return { pool: setup.poolId, points: prices.length, swaps: prices.filter(({ txId }) => txId).length, toleranceBps: Number(TOLERANCE) };
  } finally {
    replayer.close();
  }
}

export async function verifyTestnetMarket(path, fixture = FIXTURE) {
  const report = read(path);
  assert(report?.mode === fixture.mode && report.fixture === fixture.id && report.chainId === 296 &&
    report.fee === FEE && report.toleranceBps === Number(TOLERANCE) && report.prices.length === fixture.points.length &&
    await rpc('eth_chainId', []) === '0x128', 'Invalid Hedera testnet replay report');
  const pool = await mirror(`contracts/${report.poolId}`);
  const assets = [hexAddress(report.base), hexAddress(report.quote)].sort();
  const [expectedPool] = await call(hexAddress(FACTORY), factoryAbi, 'getPool', [...assets, FEE]);
  const [firstAsset] = await call(report.pool, poolAbi, 'token0');
  assert(pool.evm_address.toLowerCase() === report.pool.toLowerCase() && expectedPool.toLowerCase() === report.pool.toLowerCase() &&
    (hexAddress(report.base) === firstAsset.toLowerCase()) === report.baseIsToken0, 'Pool or token orientation differs from the report');
  const operator = await mirror(`accounts/${report.operator}`);
  assert(operator.evm_address.toLowerCase() === report.wallet.toLowerCase(), 'Replayer wallet does not match the testnet account');
  const mint = await txRecord(report.mint);
  assert(mint?.result === 'SUCCESS' && mint.to.toLowerCase() === hexAddress(MANAGER) &&
    [hexAddress(report.operator), operator.evm_address.toLowerCase()].includes(mint.from.toLowerCase()), 'Replayer mint is unverified');
  const senders = [hexAddress(report.operator), report.wallet.toLowerCase()];
  const poolAddresses = [hexAddress(report.poolId), report.pool.toLowerCase()];
  let previous = BigInt(mint.block_number);
  let swaps = 0;
  let maxErrorBps = 0;
  for (const [index, measured] of report.prices.entries()) {
    const { tradeId, priceUsdPerUsdc } = fixture.points[index];
    assert(measured.tradeId === tradeId && measured.target === priceUsdPerUsdc &&
      /^0x[0-9a-f]+$/.test(measured.observationBlock) && BigInt(measured.observationBlock) >= previous,
    `Invalid historical checkpoint for trade ${tradeId}`);
    previous = BigInt(measured.observationBlock);
    if (measured.txId) {
      const swap = await txRecord(measured.txId);
      assert(swap?.result === 'SUCCESS' && toQuantity(swap.block_number) === measured.observationBlock &&
        swap.to.toLowerCase() === hexAddress(ROUTER) && senders.includes(swap.from.toLowerCase()) &&
        swap.logs.some((log) => poolAddresses.includes(log.address.toLowerCase()) && log.topics[0] === poolAbi.getEvent('Swap').topicHash),
      `Missing isolated pool swap for trade ${tradeId}`);
      swaps++;
    }
    const [sqrtPrice] = await call(report.pool, poolAbi, 'slot0', [], {}, measured.observationBlock);
    const observed = priceForSqrt(sqrtPrice, report.baseIsToken0);
    const target = parsePrice(priceUsdPerUsdc);
    assert(formatPrice(observed) === measured.observed && priceWithinBps(observed, target, TOLERANCE),
      `Public pool price differs at trade ${tradeId}`);
    maxErrorBps = Math.max(maxErrorBps, Math.abs(Number(observed - target)) * 10_000 / Number(target));
  }
  return { pool: report.poolId, points: report.prices.length, swaps, toleranceBps: Number(TOLERANCE), maxErrorBps };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, prefix, speed = '1200'] = process.argv;
  try {
    assert(prefix && ['setup', 'run', 'verify'].includes(mode),
      'Use setup|run <private-journal-prefix> [clock-speed] or verify <public-report.json>');
    const result = mode === 'verify' ? await verifyTestnetMarket(prefix) : mode === 'setup' ? await setup(prefix) : await runTestnetMarket(prefix, Number(speed));
    console.log(encodeJSON(result));
  } catch (error) {
    console.error(error.status?.toString() ?? error.message);
    process.exitCode = 1;
  }
}
