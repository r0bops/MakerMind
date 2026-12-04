import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Interface, Wallet, keccak256, toQuantity } from 'ethers';
import { Pool } from 'pg';
import { initializeBudget, prepareExposureStorage, readExposureBudget } from '../exposure-budget.mjs';
import { positionAmounts } from '../pool-price.mjs';
import { inspectUniswapPool, preflightUniswapMint, prepareUniswapMint, reconcileUniswapMint, robinhoodPool } from '../uniswap-v4-position.mjs';
import { journalVenueShiftMint, planVenueShift, prepareVenueShiftMint, reconcileVenueShift,
  sourceExposureId, stageVenueShift } from '../venue-shift.mjs';

const port = Number(process.env.MAKERMIND_UNISWAP_FORK_PORT ?? 8556);
assert.ok(Number.isSafeInteger(port) && port >= 1 && port <= 65535, 'Invalid local fork port');
const LOCAL_RPC = `http://127.0.0.1:${port}`;
const FIXTURE_ACCOUNT = '0x2ad12a72362704367e99a344cff5affddf7f5def';
const token = new Interface(['function transfer(address to,uint256 value) returns (bool)']);
const SIZING_LIQUIDITY = 10n ** 20n;
const sqrtAtTick = (tick) => BigInt(Math.floor(Math.exp(Math.log1p(0.0001) * tick / 2) * 2 ** 96));
const database = process.env.MAKERMIND_VENUE_SHIFT_DATABASE_URL;
const hederaPlan = fileURLToPath(new URL('../fixtures/hedera-inventory-run.json', import.meta.url));

async function rpc(method, params = []) {
  const response = await fetch(LOCAL_RPC, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(25_000) });
  const result = await response.json();
  if (result.error) throw new Error(`${method}: ${result.error.message}`);
  return result.result;
}

async function confirm(hash) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const result = await rpc('eth_getTransactionReceipt', [hash]);
    if (result) {
      assert.equal(result.status, '0x1');
      return hash;
    }
    await delay(500);
  }
  throw new Error(`Local fork did not index ${hash}`);
}

async function submit(from, tx) {
  const gas = BigInt(await rpc('eth_estimateGas', [{ from, ...tx }]));
  return confirm(await rpc('eth_sendTransaction', [{ from, ...tx, gas: toQuantity(gas * 12n / 10n) }]));
}

async function rehearseVenueShift(wallet, terms, transaction) {
  const pool = new Pool({ connectionString: database });
  const owner = '0.0.11720073';
  const source = { vault: '0.0.11721019', serial: '493', exposure: '10000000' };
  try {
    await prepareExposureStorage(pool);
    await initializeBudget(pool, { owner, capacity: '14000000', valuation: 'venue-shift-rehearsal',
      validUntil: new Date(Date.now() + 300_000).toISOString(), observed: [
        { id: sourceExposureId(source), venue: 'saucerswap-v2', kind: 'position', amount: source.exposure },
        { id: 'other-active-risk', venue: 'other', kind: 'order', amount: '4000000' },
      ] });
    const input = { owner, valuation: 'venue-shift-rehearsal', source,
      destination: { idle: terms.caps.map(String), usdUpperMarks: ['1000000', '2000000000'] },
      activity: { saucerswap: '1000000', uniswap: '7000000' }, expectedGain: '40000', totalCost: '10000',
      mint: { ...terms, caps: terms.caps.map(String), liquidity: terms.liquidity.toString() } };
    assert.deepEqual(planVenueShift({ ...input, expectedGain: input.totalCost }), { action: 'HOLD', reason: 'COST_EXCEEDS_EXPECTED_GAIN' });
    assert.equal((await readExposureBudget(pool, owner)).used, '14000000');
    const plan = planVenueShift(input);
    await assert.rejects(stageVenueShift(pool, { ...plan, destinationExposure: '1' }, hederaPlan, { localFork: true }),
      /differs from the plan calculated from its inputs/);
    await assert.rejects(stageVenueShift(pool, plan, hederaPlan), /recipient must match the verified Hedera owner/);
    assert.equal((await readExposureBudget(pool, owner)).used, '14000000');
    const stage = await stageVenueShift(pool, plan, hederaPlan, { localFork: true });
    assert.equal(stage.status.accepted, true);
    assert.deepEqual((await stageVenueShift(pool, plan, hederaPlan, { localFork: true })).reservation, stage.reservation);
    assert.equal(stage.sourceRemainingExposure, '4000001');
    assert.equal((await readExposureBudget(pool, owner)).used, '8074001');
    const [gas, gasPrice, nonce] = await Promise.all([rpc('eth_estimateGas', [{ from: wallet.address, ...transaction }]),
      rpc('eth_gasPrice'), rpc('eth_getTransactionCount', [wallet.address, 'pending'])]);
    const ready = await prepareVenueShiftMint(pool, plan, stage, rpc, { localFork: true });
    assert.equal(ready.state, 'SIGNING');
    assert.deepEqual(ready.transaction, transaction);
    const envelope = { ...ready.transaction, chainId: ready.chainId, type: 0,
      gasLimit: BigInt(gas) * 12n / 10n, gasPrice: BigInt(gasPrice), nonce: Number(nonce) };
    const changed = await wallet.signTransaction({ ...envelope, data: '0x' });
    await assert.rejects(journalVenueShiftMint(pool, plan, stage, changed, { localFork: true }), /differs from the reserved mint/);
    const signed = await wallet.signTransaction(envelope);
    const pendingHash = keccak256(signed);
    assert.deepEqual(await journalVenueShiftMint(pool, plan, stage, signed, { localFork: true }), { state: 'submitted', hash: pendingHash });
    assert.deepEqual(await prepareVenueShiftMint(pool, plan, stage, rpc, { localFork: true }), { state: 'submitted', hash: pendingHash });
    assert.equal(await rpc('eth_sendRawTransaction', [signed]), pendingHash);
    await confirm(pendingHash);
    await assert.rejects(reconcileVenueShift(pool, plan, stage, rpc, pendingHash), /no longer matches its reservation/);
    const shift = await reconcileVenueShift(pool, plan, stage, rpc, undefined, { localFork: true });
    assert.equal(shift.hcs, null);
    assert.equal((await readExposureBudget(pool, owner)).used, '8074001');
    console.log(JSON.stringify({ source: shift.source.transactionHash, sourceRemainingExposure: stage.sourceRemainingExposure,
      destination: shift.destination.hash, destinationExposure: stage.reservation.amount, totalExposure: '8074001', cap: '14000000',
      mode: 'verified-source-and-local-fork', hcs: shift.hcs }));
    return pendingHash;
  } finally {
    await pool.end();
  }
}

test('the verified Uniswap V4 contracts mint and reconcile one owner-bound position on an isolated fork', async () => {
  assert.match(await rpc('web3_clientVersion'), /anvil/i);
  const { sqrtPriceX96, tick } = await inspectUniswapPool(rpc);
  const wallet = Wallet.createRandom();
  const owner = wallet.address;
  const center = Math.round(tick / 60) * 60;
  const tickLower = center - 600;
  const tickUpper = center + 600;
  const caps = [10_000n, 32_000_000_000_000n];
  const amountsPerSize = positionAmounts(SIZING_LIQUIDITY, sqrtPriceX96, sqrtAtTick(tickLower), sqrtAtTick(tickUpper));
  const [size0, size1] = caps.map((max, i) => max * SIZING_LIQUIDITY / amountsPerSize[i]);
  const liquidity = (size0 < size1 ? size0 : size1) / 2n;
  const latest = await rpc('eth_getBlockByNumber', ['latest', false]);
  const terms = { owner, tickLower, tickUpper, liquidity, caps, deadline: Number(latest.timestamp) + 1800 };
  const prepared = prepareUniswapMint(terms);
  const unfunded = await preflightUniswapMint(rpc, terms);
  assert.deepEqual(unfunded.blockers, ['NO_TEST_ETH', 'INSUFFICIENT_TOKEN_BALANCE', 'PERMIT2_APPROVALS_PENDING']);

  // These local-only calls seed a fresh Anvil wallet with balances from the published test fixture.
  await rpc('anvil_setBalance', [FIXTURE_ACCOUNT, toQuantity(10n ** 18n)]);
  await rpc('anvil_impersonateAccount', [FIXTURE_ACCOUNT]);
  try {
    for (const [i, currency] of robinhoodPool.key.slice(0, 2).entries()) {
      await submit(FIXTURE_ACCOUNT, { to: currency, data: token.encodeFunctionData('transfer', [owner, caps[i]]) });
    }
  } finally {
    await rpc('anvil_stopImpersonatingAccount', [FIXTURE_ACCOUNT]);
  }
  await rpc('anvil_setBalance', [owner, toQuantity(10n ** 18n)]);
  await rpc('anvil_impersonateAccount', [owner]);
  let hash;
  try {
    for (const approval of prepared.approvals) await submit(owner, approval);
    const funded = await preflightUniswapMint(rpc, terms);
    assert.deepEqual(funded.blockers, []);
    assert.equal(funded.gasEstimate.stage, 'mint');
    assert.ok(funded.gasEstimate.units > 0n);
    hash = database ? await rehearseVenueShift(wallet, terms, prepared.mint) : await submit(owner, prepared.mint);
  } finally {
    await rpc('anvil_stopImpersonatingAccount', [owner]);
  }
  const evidence = await reconcileUniswapMint(rpc, terms, hash, { localFork: true });
  assert.equal(evidence.execution, 'local-fork');
  assert.equal(evidence.liquidity, liquidity);
  assert.ok(evidence.balances.every(({ spent }) => spent > 0n));
  await assert.rejects(reconcileUniswapMint(rpc, { ...terms, liquidity: liquidity + 1n }, hash, { localFork: true }),
    /Receipt does not match/);
  console.log(JSON.stringify(evidence, (_, value) => typeof value === 'bigint' ? value.toString() : value));
});
