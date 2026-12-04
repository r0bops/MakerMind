import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Contract, ContractFactory, JsonRpcProvider, Wallet, id, keccak256 } from 'ethers';
import { issueLiquidityPolicy } from './jit-policy.mjs';

const CHAIN = 4663;
const AQUA = '0x1111113ccf1426a8e30e2bff5e005d929bf6a90a';
const abi = [
  'function ship(address app,bytes strategy,address[] tokens,uint256[] amounts) returns (bytes32)',
  'function dock(address app,bytes32 strategyHash,address[] tokens)',
  'function rawBalances(address maker,address app,bytes32 strategyHash,address token) view returns (uint248 balance,uint8 tokensCount)',
  'function safeBalances(address maker,address app,bytes32 strategyHash,address token0,address token1) view returns (uint256,uint256)',
];
const market = 'robinhood:fork:mock-base/mock-quote';
const consumer = 'aqua-fork-consumer';
const amount = 5_000_000n;
const fillPrice = 994_900n;

function artifact(directory, name) {
  return JSON.parse(readFileSync(new URL(`../foundry/out/${directory}.sol/${name}.json`, import.meta.url), 'utf8'));
}

async function deploy(signer, directory, name, args = []) {
  const built = artifact(directory, name);
  const contract = await new ContractFactory(built.abi, built.bytecode.object, signer).deploy(...args);
  return contract.waitForDeployment();
}

function assertRegistryEvent(receipt, signature) {
  assert.equal(receipt.logs.filter((log) => log.address.toLowerCase() === AQUA && log.topics[0] === id(signature)).length, 1);
}

async function demo(provider) {
  const node = await provider.send('anvil_nodeInfo', []);
  const forkBlock = node.forkConfig?.forkBlockNumber;
  assert(forkBlock && (await provider.getNetwork()).chainId === BigInt(CHAIN), 'Use an isolated Robinhood Chain Anvil fork');
  const origin = await provider.getBlock(forkBlock);
  const aquaCode = await provider.getCode(AQUA, forkBlock);
  assert(origin?.hash && aquaCode !== '0x', 'Canonical Aqua registry is unavailable at the fork block');
  const maker = await provider.getSigner(0);
  const taker = await provider.getSigner(1);
  const officer = Wallet.createRandom();
  const makerAddress = await maker.getAddress();
  const takerAddress = await taker.getAddress();
  const base = await deploy(maker, 'MandateVault.t', 'MintToken');
  const quote = await deploy(maker, 'MandateVault.t', 'MintToken');
  const tokens = await Promise.all([base.getAddress(), quote.getAddress()]);
  const app = await deploy(maker, 'AquaPolicyConsumer', 'AquaPolicyConsumer',
    [AQUA, makerAddress, takerAddress, officer.address, ...tokens, consumer, market]);
  const verifier = await app.getAddress();
  const aqua = new Contract(AQUA, abi, maker);
  const strategy = await app.strategy();
  const strategyHash = await app.strategyHash();
  assert.equal(keccak256(strategy), strategyHash);

  await (await base.mint(makerAddress, 8_500_000)).wait();
  await (await quote.mint(takerAddress, 6_000_000)).wait();
  await (await base.approve(AQUA, amount)).wait();
  await (await quote.connect(taker).approve(verifier, amount)).wait();
  const shipped = await (await aqua.ship(verifier, strategy, tokens, [amount, 0])).wait();
  assertRegistryEvent(shipped, 'Shipped(address,address,bytes32,bytes)');
  assert.deepEqual([...(await aqua.safeBalances(makerAddress, verifier, strategyHash, ...tokens))], [amount, 0n]);
  assert.equal(await base.balanceOf(makerAddress), 8_500_000n);

  const { plan } = JSON.parse(readFileSync(new URL('./fixtures/hedera-spot-hedge-run.json', import.meta.url), 'utf8'));
  const now = (await provider.getBlock('latest')).timestamp;
  const request = { requestId: 'aqua-fork-1', consumer, market, amount: '8500000', price: fillPrice.toString() };
  const settings = { market, price: plan.price, signer: officer, now, chainId: CHAIN, verifyingContract: verifier,
    mandate: { maxAllocation: amount.toString(), makerFeeBps: 0, adverseFlowBps: 10, maxPriceDeviationBps: 50,
      fixedCosts: '3000', ttlSeconds: 60 } };
  const approved = await issueLiquidityPolicy(request, settings);
  assert.equal(approved.decision, 'ALLOW');
  const decline = await issueLiquidityPolicy({ ...request, price: plan.price.reference.priceBaseUnits }, settings);
  assert.equal(decline.reason, 'HOLD_WINS_AFTER_COSTS');

  const takerApp = app.connect(taker);
  const fill = (offer, quantity = amount, price = fillPrice) =>
    takerApp.fill.staticCall(offer.policy, quantity, price, offer.signature);
  await assert.rejects(fill(approved, amount + 1n), /OutOfBounds/);
  await assert.rejects(fill(approved, amount, BigInt(approved.policy.minPrice) - 1n), /OutOfBounds/);
  await assert.rejects(fill({ ...approved, policy: { ...approved.policy, valuation: 'tampered' } }), /InvalidPolicy/);
  const otherDomain = await issueLiquidityPolicy(request, { ...settings, chainId: 296 });
  await assert.rejects(fill(otherDomain), /InvalidPolicy/);
  const otherVerifier = await issueLiquidityPolicy(request, { ...settings, verifyingContract: tokens[0] });
  await assert.rejects(fill(otherVerifier), /InvalidPolicy/);
  await assert.rejects(app.fill.staticCall(approved.policy, amount, fillPrice, approved.signature), /InvalidPolicy/);
  const snapshot = await provider.send('evm_snapshot', []);
  await provider.send('evm_setNextBlockTimestamp', [approved.policy.expiresAt]);
  await provider.send('evm_mine', []);
  await assert.rejects(fill(approved), /InvalidPolicy/);
  assert.equal(await provider.send('evm_revert', [snapshot]), true);
  assert.equal(await base.balanceOf(makerAddress), 8_500_000n);

  const filled = await (await takerApp.fill(approved.policy, amount, fillPrice, approved.signature)).wait();
  assertRegistryEvent(filled, 'Pulled(address,address,bytes32,address,uint256)');
  assertRegistryEvent(filled, 'Pushed(address,address,bytes32,address,uint256)');
  const paidQuote = amount * fillPrice / 1_000_000n;
  assert.deepEqual([...(await aqua.safeBalances(makerAddress, verifier, strategyHash, ...tokens))], [0n, paidQuote]);
  assert.deepEqual(await Promise.all([base.balanceOf(makerAddress), base.balanceOf(takerAddress), quote.balanceOf(makerAddress),
    quote.balanceOf(takerAddress), base.balanceOf(AQUA), quote.balanceOf(AQUA), quote.balanceOf(verifier),
    base.allowance(makerAddress, AQUA), quote.allowance(verifier, AQUA)]),
  [3_500_000n, amount, paidQuote, 6_000_000n - paidQuote, 0n, 0n, 0n, 0n, 0n]);
  await assert.rejects(fill(approved), /PolicyUsed/);

  const docked = await (await aqua.dock(verifier, strategyHash, tokens)).wait();
  assertRegistryEvent(docked, 'Docked(address,address,bytes32)');
  for (const token of tokens) assert.equal((await aqua.rawBalances(makerAddress, verifier, strategyHash, token)).balance, 0n);
  assert.equal(await quote.balanceOf(makerAddress), paidQuote);
  return { mode: 'local-robinhood-fork', chainId: CHAIN, forkBlock, forkBlockHash: origin.hash, registry: AQUA,
    registryCodeHash: keccak256(aquaCode), strategyHash, filled: { baseUnits: amount.toString(), quoteUnits: paidQuote.toString() },
    receipts: { ship: shipped.hash, fill: filled.hash, dock: docked.hash },
    rejected: ['allocation', 'price', 'tampering', 'wrong-chain signature', 'wrong consumer contract', 'wrong caller', 'repeat fill', 'expiry'], decline };
}

const url = new URL(process.argv[2] ?? 'http://127.0.0.1:18570');
assert(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && !url.username && !url.password &&
  url.pathname === '/' && !url.search && !url.hash, 'Use a local loopback Anvil RPC URL');
const provider = new JsonRpcProvider(url.href, undefined, { cacheTimeout: -1 });
try { console.log(JSON.stringify(await demo(provider), null, 2)); }
finally { provider.destroy(); }
