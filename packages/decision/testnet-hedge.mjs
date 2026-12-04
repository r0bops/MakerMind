import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import {
  AccountAllowanceApproveTransaction, Client, ContractExecuteTransaction, Hbar, PrivateKey, TransactionReceiptQuery,
} from '@hiero-ledger/sdk';
import { Interface, ZeroAddress, formatUnits } from 'ethers';
import { sizeHedge } from './hedge.mjs';
import { parsePrice, priceForSqrt } from './pool-price.mjs';
import { canonical } from './trail.mjs';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const RELAY = 'https://testnet.hashio.io/api';
const V1 = '0.0.19264';
const V2 = '0.0.1414040';
const FACTORY = '0.0.1197038';
const OWNER = '0.0.11720073';
const market = JSON.parse(readFileSync(new URL('./fixtures/hedera-depeg-market-run.json', import.meta.url), 'utf8'));
const desk = JSON.parse(readFileSync(new URL('./fixtures/hedera-depeg-desk-run.json', import.meta.url), 'utf8'));
const recorded = JSON.parse(readFileSync(new URL('./fixtures/usdc-depeg-kraken-2023-03.json', import.meta.url), 'utf8')).points.at(-1);
const pair = [market.base, market.quote];
const mandate = { decimals: 6, targetBaseBps: 6000, bandBps: 500, slippageBps: 20, maxQuoteLossBps: 200,
  stressMoveBps: 1000, inputIncrement: '1000', maxInput: '10000000' };

const abi = new Interface([
  'function owner() view returns(address)',
  'function withdrawInventory(uint256 amount0,uint256 amount1)',
  'function balanceOf(address) view returns(uint256)',
  'function allowance(address,address) view returns(uint256)',
  'function factory() view returns(address)',
  'function getPair(address,address) view returns(address)',
  'function getPool(address,address,uint24) view returns(address)',
  'function slot0() view returns(uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns(uint256)',
  'event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)',
]);

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const addr = (id) => '0x' + BigInt(id.split('.')[2]).toString(16).padStart(40, '0');
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const nativeId = (id) => id.replace('@', '-').replace(/\.(\d{9})$/, '-$1');
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, value) => writeFileSync(path, canonical(value) + '\n', { flag: 'wx', mode: 0o600, flush: true });
function optional(path) {
  try { return read(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function request(url, init) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(12000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Request failed for ' + url);
  return response.json();
}

async function rpc(method, params) {
  const response = await request(RELAY, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 }) });
  assert(response && !response.error, response?.error?.message || 'Testnet RPC returned no result');
  return response.result;
}

async function call(to, method, args = [], block = 'latest', from) {
  const result = await rpc('eth_call', [{ to, from, data: abi.encodeFunctionData(method, args) }, block]);
  return abi.decodeFunctionResult(method, result)[0];
}

const mirror = (path) => request(MIRROR + '/' + path);
const txResult = (id) => mirror('contracts/results/' + nativeId(id));
const asBlock = (number) => '0x' + BigInt(number).toString(16);
const balances = async (account, block) => Promise.all(pair.map(async (id) =>
  String(await call(addr(id), 'balanceOf', [account], block))));

async function indexed(fn, label) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const value = await fn();
    if (value) return value;
    await delay(1000);
  }
  throw new Error('Mirror Node has not confirmed ' + label + '. Re-run with the same journal.');
}

function swapInput(amount, minimum, deadline, buy = false) {
  const [base, quote] = pair.map(addr);
  return [buy ? quote : base, buy ? base : quote, 3000, addr(desk.vault), deadline, amount, minimum, 0];
}

export async function buildHedgeReplayPlan(block, wallet, reference) {
  const vault = addr(desk.vault);
  const [portfolio, v1Factory, ...pools] = await Promise.all([
    balances(vault, block), call(addr(V1), 'factory', [], block),
    ...[500, 1500, 3000, 10000].map((fee) => call(addr(FACTORY), 'getPool', [...pair.map(addr), fee], block)),
  ]);
  const v1Pool = await call(v1Factory, 'getPair', pair.map(addr), block);
  assert(same(pools[2], market.pool) && [v1Pool, pools[0], pools[1], pools[3]].every((pool) => pool === ZeroAddress),
    'Route availability changed. Inspect the additional pools before ranking a new hedge.');
  const sqrt = await call(market.pool, 'slot0', [], block);
  const unixSeconds = Number(BigInt(recorded.tradeAtUnixNs) / 1000000000n);
  const price = {
    decisionAt: unixSeconds,
    policy: { source: 'saucerswap-v2:' + market.poolId, decimals: 6, maxAgeSeconds: 60, maxDivergenceBps: 100 },
    mark: { source: 'saucerswap-v2:' + market.poolId, snapshot: 'block:' + block, observedAt: unixSeconds, decimals: 6,
      priceBaseUnits: (priceForSqrt(sqrt, true) / 100n).toString() },
    reference: reference ?? { source: 'kraken-usdc-usd-recorded', snapshot: 'trade:' + recorded.tradeId, observedAt: unixSeconds, decimals: 6,
      priceBaseUnits: (parsePrice(recorded.priceUsdPerUsdc) / 100n).toString() },
  };
  const blockData = await rpc('eth_getBlockByNumber', [block, false]);
  const quoteDeadline = Number(BigInt(blockData.timestamp)) + 10000;
  const memo = new Map();
  const routes = [{ id: 'SaucerSwap V1', unavailable: 'NO_PAIR' },
    { id: 'SaucerSwap V2 500', unavailable: 'NO_POOL' }, { id: 'SaucerSwap V2 1500', unavailable: 'NO_POOL' },
    { id: 'SaucerSwap V2 10000', unavailable: 'NO_POOL' },
    { id: 'SaucerSwap V2 3000', fee: '120000', quote: async (direction, amount) => {
      const key = direction + amount;
      if (!memo.has(key)) memo.set(key, call(addr(V2), 'exactInputSingle',
        [swapInput(amount, 0n, quoteDeadline, direction === 'BUY_BASE')], block, market.wallet).then(String));
      return memo.get(key);
    } }];
  const inputs = { balances: { base: portfolio[0], quote: portfolio[1] }, price, mandate, routes };
  const decision = await sizeHedge(inputs);
  const lowStress = await sizeHedge({ ...inputs, mandate: { ...mandate, stressMoveBps: 25 } });
  const headlineOnly = await sizeHedge({ ...inputs, price: { ...price, reference: null },
    routes: [{ id: 'sentinel', quote() { throw new Error('Invalid price reached quote execution'); } }] });
  assert(decision.action === 'SWAP' && decision.selected?.direction === 'SELL_BASE' &&
    lowStress.reason === 'COST_EXCEEDS_RISK_REDUCTION' && headlineOnly.reason === 'MISSING_REFERENCE', 'Unexpected hedge fixture outcome');
  return { source: 'replayed-market', network: 'hedera:testnet', marketBlock: block, owner: OWNER, ownerWallet: wallet,
    price, mandate, portfolio, ownerBalances: await balances(wallet, block), decision, lowStress, headlineOnly };
}

async function send(prefix, name, client, tx) {
  const file = prefix + '.' + name + '.json';
  let state = optional(file);
  if (!state) {
    tx.freezeWith(client);
    state = { id: tx.transactionId.toString() };
    write(file, state);
    await tx.execute(client);
  }
  const receipt = await new TransactionReceiptQuery().setTransactionId(state.id).execute(client);
  assert(receipt.status.toString() === 'SUCCESS', name + ' failed');
  return state.id;
}

function contract(id, method, args, gas) {
  const data = abi.encodeFunctionData(method, args);
  return new ContractExecuteTransaction().setContractId(id).setMaxTransactionFee(new Hbar(4))
    .setGas(gas).setFunctionParameters(Buffer.from(data.slice(2), 'hex'));
}

async function reconcile(plan, receipts) {
  const [withdrawal, swap] = await Promise.all([indexed(() => txResult(receipts.withdrawal), 'withdrawal receipt'),
    indexed(() => txResult(receipts.swap), 'swap receipt')]);
  const { input, minOutput } = plan.decision.selected;
  const [owner, ownerNative] = [plan.ownerWallet, addr(OWNER)];
  const vault = addr(desk.vault);
  assert([withdrawal, swap].every(({ result, from }) => result === 'SUCCESS' && [owner, ownerNative].some((id) => same(from, id))) &&
    same(withdrawal.to, vault) && same(swap.to, addr(V2)) &&
    withdrawal.function_parameters === abi.encodeFunctionData('withdrawInventory', [input, 0]) &&
    swap.function_parameters === abi.encodeFunctionData('exactInputSingle', [swapInput(input, minOutput, receipts.deadline)]),
  'Receipts differ from the owner-approved hedge');
  const events = swap.logs.flatMap((log) => {
    if (!same(log.address, market.pool)) return [];
    const event = abi.parseLog(log);
    return event?.name === 'Swap' ? [event.args] : [];
  });
  assert(events.length === 1, 'Expected one pool swap event');
  const event = events[0];
  const paid = event.amount0;
  const output = -event.amount1;
  assert(same(event.recipient, vault) && paid === BigInt(input) && output >= BigInt(minOutput),
    'Swap did not spend the exact input and settle to the vault');
  const [portfolio, wallet, allowance] = await Promise.all([
    balances(vault, asBlock(swap.block_number)), balances(owner, asBlock(swap.block_number)),
    call(addr(pair[0]), 'allowance', [owner, addr(V2)], asBlock(swap.block_number)),
  ]);
  assert(BigInt(portfolio[0]) === BigInt(plan.portfolio[0]) - paid && BigInt(portfolio[1]) === BigInt(plan.portfolio[1]) + output &&
    canonical(wallet) === canonical(plan.ownerBalances) && allowance === 0n, 'Hedge balances or allowance did not reconcile');
  const price = BigInt(plan.price.reference.priceBaseUnits);
  const baseValue = BigInt(portfolio[0]) * price;
  const total = baseValue + BigInt(portfolio[1]) * 1000000n;
  assert(baseValue * 10000n >= 5500n * total && baseValue * 10000n <= 6500n * total, 'Settled portfolio is outside the band');
  const native = await Promise.all([receipts.withdrawal, receipts.allowance, receipts.swap]
    .map((id) => indexed(() => mirror('transactions/' + nativeId(id)), 'transaction fee')));
  return { swapHash: swap.hash, withdrawalHash: withdrawal.hash, portfolio, wallet, markBaseBps: String(baseValue * 10000n / total),
    paid: formatUnits(paid, 6), output: formatUnits(output, 6),
    totalFeesTinybar: native.reduce((sum, tx) => sum + tx.transactions[0].charged_tx_fee, 0) };
}

async function main(mode, path) {
  assert(['plan', 'submit', 'verify'].includes(mode) && path && await rpc('eth_chainId', []) === '0x128', 'Use plan|submit|verify <journal-or-report> on Hedera testnet');
  const account = await mirror('accounts/' + OWNER);
  const wallet = account.evm_address;
  assert(same(await call(addr(desk.vault), 'owner'), wallet), 'Vault owner differs from the test signer');
  const mockTokens = await Promise.all(pair.map((id) => mirror('tokens/' + id)));
  assert(mockTokens.every((token, i) => token?.treasury_account_id === market.operator &&
    token?.symbol === ['mmrUSDC', 'mmrUSD'][i] && Number(token.decimals) === 6), 'Spot proof is limited to the market replay tokens');
  if (mode === 'verify') {
    const report = read(path);
    const plan = await buildHedgeReplayPlan(report.plan.marketBlock, wallet);
    assert(canonical(plan) === canonical(report.plan), 'Published decision differs from historical testnet quotes');
    const settled = await reconcile(report.plan, report.receipts);
    assert(canonical(settled) === canonical(report.settled), 'Published settlement differs from public receipts');
    console.log(canonical(settled));
    return;
  }
  const planPath = path + '.plan.json';
  let plan = optional(planPath);
  if (!plan) {
    plan = await buildHedgeReplayPlan(await rpc('eth_blockNumber', []), wallet);
    write(planPath, plan);
  }
  if (mode === 'plan') {
    console.log(canonical(plan));
    return;
  }
  const key = PrivateKey.fromStringECDSA(process.env.MAKERMIND_HEDGE_OWNER_KEY ?? '');
  assert(key.publicKey.toStringRaw() === account.key.key && await rpc('eth_chainId', []) === '0x128', 'Testnet owner key does not match');
  const prev = optional(path + '.result.json');
  if (prev) {
    console.log(canonical(await reconcile(prev.plan, prev.receipts)));
    return;
  }
  const newPlan = await buildHedgeReplayPlan(plan.marketBlock, wallet);
  assert(canonical(newPlan) === canonical(plan), 'Test plan differs from the reproducible public quotes');
  const { input, minOutput } = plan.decision.selected;
  const client = Client.forTestnet().setOperator(OWNER, key).setMaxAttempts(3).setRequestTimeout(30000);
  try {
    let terms = optional(path + '.terms.json');
    if (!terms) {
      assert(canonical(await balances(addr(desk.vault))) === canonical(plan.portfolio) &&
        canonical(await balances(wallet)) === canonical(plan.ownerBalances), 'Testnet inventory changed after planning');
      terms = { deadline: Math.floor(Date.now() / 1000) + 150 };
      write(path + '.terms.json', terms);
    }
    const { deadline } = terms;
    const withdrawal = await send(path, 'withdrawal', client, contract(desk.vault, 'withdrawInventory', [input, 0], 350000));
    const allowance = await send(path, 'allowance', client, new AccountAllowanceApproveTransaction()
      .approveTokenAllowance(pair[0], OWNER, V2, BigInt(input)).setMaxTransactionFee(new Hbar(3)));
    const params = swapInput(input, minOutput, deadline);
    if (!optional(path + '.swap.json')) {
      assert(Date.now() / 1000 < deadline, 'Swap terms expired');
      await call(addr(V2), 'exactInputSingle', [params], 'latest', wallet);
    }
    const swap = await send(path, 'swap', client, contract(V2, 'exactInputSingle', [params], 2600000));
    const receipts = { withdrawal, allowance, swap, deadline };
    const settled = await reconcile(plan, receipts);
    write(path + '.result.json', { plan, receipts, settled });
    console.log(canonical(settled));
  } finally {
    client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(...process.argv.slice(2)).catch((error) => {
    console.error(error.status?.toString() ?? error.message);
    process.exitCode = 1;
  });
}
