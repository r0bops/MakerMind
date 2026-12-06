import assert from 'node:assert/strict';
import test from 'node:test';
import { Interface, ZeroHash, getAddress } from 'ethers';
import { prepareEthereumMint, readSetupMarket, venues } from '../mainnet-setup.mjs';
import { prepareHederaVault, verifyVaultRuntime } from '../mainnet-vault.mjs';
import { checkReference, valueUsdMicros } from '../mainnet-rehearsal-policy.mjs';
import { MINT_TERMS } from '../range-receipt.mjs';
import { sdkSqrtRatioAtTick } from '../uniswap-sdk.mjs';

const owner = '0x' + '1'.repeat(40),
  vault = '0x' + '2'.repeat(40),
  executor = '0x' + '3'.repeat(40);
const market = (venue, tick, spacing) => ({
  ...venue,
  head: { number: '0x2', hash: ZeroHash, timestamp: '0x64' },
  sqrtPriceX96: String(sdkSqrtRatioAtTick(tick)),
  currentTick: tick,
  tickSpacing: spacing,
  liquidity: '10000000000000000',
});
const ethereum = market(venues.ethereum, 203840, 10),
  hedera = market(venues.hedera, -26400, 30);
const now = () => 101000;
const entry = {
  owner,
  tickLower: 203000,
  tickUpper: 204800,
  usdcMaxRaw: '2000000',
  wethMaxRaw: '1000000000000000',
  slippageBps: 10,
  deadline: 160,
};
const tokenAbi = new Interface([
  'function approve(address,uint256) returns(bool)',
  'function balanceOf(address) returns(uint256)',
  'function allowance(address,address) returns(uint256)',
]);
const mintAbi = new Interface([
  'function mint((address token0,address token1,uint24 fee,int24 tickLower,int24 tickUpper,uint256 amount0Desired,uint256 amount1Desired,uint256 amount0Min,uint256 amount1Min,address recipient,uint256 deadline)) payable returns(uint256,uint128,uint256,uint256)',
]);

test('Ethereum SDK rehearsal encodes capped amounts, exact approvals and owner-only proceeds', async () => {
  const allowances = new Map();
  const rpc = async (method, params) => {
    if (method === 'eth_getBlockByNumber') return ethereum.head;
    assert.equal(method, 'eth_call');
    const [{ data, to, from }, tag] = params;
    assert.equal(tag, ethereum.head.number);
    if (to === ethereum.manager) {
      const args = mintAbi.parseTransaction({ data }).args[0];
      assert.equal(args.recipient, owner);
      assert.equal(from, owner);
      assert(args.amount0Desired <= BigInt(entry.usdcMaxRaw) && args.amount1Desired <= BigInt(entry.wethMaxRaw));
      assert(args.amount0Min > 0n && args.amount1Min > 0n);
      return mintAbi.encodeFunctionResult('mint', [57, 3, args.amount0Desired, args.amount1Desired]);
    }
    const { name } = tokenAbi.parseTransaction({ data });
    return tokenAbi.encodeFunctionResult(name, [name === 'balanceOf' ? 2n ** 120n : (allowances.get(to) ?? 0n)]);
  };
  const built = await prepareEthereumMint(ethereum, entry, rpc, now);
  assert.equal(built.status, 'allowance-required');
  assert.equal(built.approvals.length, 2);
  for (const tx of built.approvals) {
    const [spender, amount] = tokenAbi.parseTransaction(tx).args;
    assert.equal(spender, getAddress(ethereum.manager));
    allowances.set(tx.to, amount);
  }
  assert.equal((await prepareEthereumMint(ethereum, entry, rpc, now)).simulation.tokenId, '57');
  allowances.set(ethereum.tokens[0], 2n ** 255n);
  assert.deepEqual(
    (await prepareEthereumMint(ethereum, entry, rpc, now)).approvals.map((tx) => tokenAbi.parseTransaction(tx).args[1]),
    [0n, BigInt(built.inventory[0].required)]
  );
  await assert.rejects(prepareEthereumMint(ethereum, { ...entry, tickLower: 203001 }, rpc, now), /tick range/);
  await assert.rejects(prepareEthereumMint(ethereum, { ...entry, deadline: 99 }, rpc, now), /expired/);
});

test('mainnet observations reject the wrong chain and the reference check rejects a stale stablecoin trade', async () => {
  await assert.rejects(
    readSetupMarket(venues.ethereum, async (method) => (method === 'eth_chainId' ? '0x128' : ethereum.head), now),
    /Wrong mainnet/
  );
  const usd = {
    priceBaseUnits: '100000000',
    observedAt: 100,
    observationKind: 'provider-timestamp',
    snapshot: 'kraken:USDCUSD:trade:1',
  };
  const eth = { ...usd, priceBaseUnits: '140300000000', snapshot: 'kraken:XETHZUSD:trade:2' };
  assert.equal(valueUsdMicros(['1', '1'], ethereum, eth, usd), 2n);
  assert.throws(() => checkReference(hedera, eth, { ...usd, observedAt: -100 }, now), /USDCUSD/);
  assert.throws(() => checkReference(hedera, { ...eth, priceBaseUnits: '100000000' }, usd, now), /DIVERGENCE/);
});

const terms = '(uint256 serial,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline)';
const vaultAbi = ['owner', 'token0', 'token1', 'positionNft', 'positionManager', 'executor']
  .map((n) => 'function ' + n + '() view returns(address)')
  .concat([
    'function feeTier() returns(uint24)',
    'function heartbeatDeadline() returns(uint256)',
    'function withdrawOnly() returns(bool)',
    'function reductionNonce() returns(uint256)',
    'function approvedReduction() returns(bytes32)',
    'function associateAssets()',
    'function setExecutor(address)',
    'function startHeartbeat(uint256)',
    'function approveReduction(uint256,' + terms + ')',
    'function executeReduction(uint256,' + terms + ') returns((uint128,uint256,uint256,uint256,uint256))',
  ]);
const artifact = { abi: vaultAbi, deployedBytecode: { object: '0x6000', immutableReferences: {} } };
const vabi = new Interface(vaultAbi),
  lp = new Interface([
    'function ownerOf(uint256) returns(address)',
    'function positions(uint256) returns(address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)',
  ]);
test('Hedera rehearses the exact signer, nonce, calldata and custody before either reduction step', async () => {
  const config = {
    owner,
    vault,
    executor,
    reduction: { serial: '1', reductionBps: 100, slippageBps: 10, deadline: 200 },
  };
  let approved = ZeroHash,
    holder = vault,
    locked = false;
  const rpc = async (method, params) => {
    if (method === 'eth_getCode') return '0x6000';
    assert.equal(method, 'eth_call');
    const [{ to, data, from }, tag] = params;
    assert.equal(tag, '0x2');
    if (to.toLowerCase() !== vault) {
      const { name } = lp.parseTransaction({ data });
      return lp.encodeFunctionResult(
        name,
        name === 'ownerOf' ? [holder] : [...hedera.tokens, hedera.fee, -27000, -26010, 100000000000n, 0, 0, 0, 0]
      );
    }
    const { name } = vabi.parseTransaction({ data });
    const fields = {
      owner,
      token0: hedera.tokens[0],
      token1: hedera.tokens[1],
      positionNft: hedera.nft,
      positionManager: hedera.manager,
      feeTier: hedera.fee,
      executor,
      withdrawOnly: locked,
      heartbeatDeadline: 210,
      reductionNonce: approved === ZeroHash ? 0 : 1,
      approvedReduction: approved,
    };
    if (name === 'approveReduction') {
      assert.equal(from, owner);
      return '0x';
    }
    if (name === 'executeReduction') {
      assert.equal(from, executor);
      return vabi.encodeFunctionResult(name, [[0, 1, 1, 1, 1]]);
    }
    return vabi.encodeFunctionResult(name, [fields[name]]);
  };
  const first = await prepareHederaVault(hedera, config, artifact, rpc, now);
  assert.equal(first.reduction.simulation, 'owner-approval');
  assert.equal(first.reduction.nonce, '1');
  approved = first.reduction.digest;
  const second = await prepareHederaVault(hedera, config, artifact, rpc, now);
  assert.equal(second.reduction.simulation, 'executor-reduction');
  assert.equal(second.reduction.execute.data, first.reduction.execute.data);
  await assert.rejects(
    prepareHederaVault(hedera, { ...config, reduction: { ...config.reduction, reductionBps: 5 } }, artifact, rpc, now),
    /different reduction/
  );
  holder = owner;
  await assert.rejects(prepareHederaVault(hedera, config, artifact, rpc, now), /outside/);
  locked = true;
  await assert.rejects(prepareHederaVault(hedera, config, artifact, rpc, now), /heartbeat/);
  assert.throws(() => verifyVaultRuntime('0x6001', artifact.deployedBytecode), /code/);
});

test('SaucerSwap mint keeps the owner-approved tinybar cap when building the executor RPC value', async () => {
  const abi = [
    ...vaultAbi,
    'function mintNonce() returns(uint256)',
    'function approvedMint() returns(bytes32)',
    'function approveMint(uint256,' + MINT_TERMS + ')',
    'function executeMint(uint256,' + MINT_TERMS + ') payable returns(uint256)',
  ];
  const iface = new Interface(abi);
  const mint = {
    tickLower: -27000,
    tickUpper: -26010,
    usdcMaxRaw: '1000000',
    wethMaxRaw: '70000',
    feeTinybars: '100',
    slippageBps: 10,
    deadline: 180,
  };
  const config = { owner, vault, executor, mint };
  const fields = {
    owner,
    executor,
    feeTier: hedera.fee,
    withdrawOnly: false,
    heartbeatDeadline: 200,
    positionManager: hedera.manager,
    positionNft: hedera.nft,
    token0: hedera.tokens[0],
    token1: hedera.tokens[1],
    mintNonce: 0,
    approvedMint: ZeroHash,
  };
  const rpc = async (method, params) => {
    if (method === 'eth_getCode') return '0x6000';
    assert.equal(method, 'eth_call');
    const [{ to, from, data, value }] = params;
    if (to !== vault) {
      const name = tokenAbi.parseTransaction({ data }).name;
      const cap = to.toLowerCase() === hedera.tokens[0].toLowerCase() ? mint.usdcMaxRaw : mint.wethMaxRaw;
      return tokenAbi.encodeFunctionResult(name, [cap]);
    }
    const { name, args } = iface.parseTransaction({ data });
    if (name === 'approveMint' || name === 'executeMint') {
      assert.equal(args[1].maxHbarFee, 100n);
      assert.equal(from, name === 'approveMint' ? owner : executor);
      assert.equal(BigInt(value), name === 'approveMint' ? 0n : 1000000000000n);
      return iface.encodeFunctionResult(name, name === 'approveMint' ? [] : [17]);
    }
    return iface.encodeFunctionResult(name, [fields[name]]);
  };
  const compiled = { ...artifact, abi };
  const draft = await prepareHederaVault(hedera, config, compiled, rpc, now);
  assert.equal(draft.mint.simulation, 'owner-approval');
  fields.approvedMint = draft.mint.digest;
  fields.mintNonce++;
  assert.equal((await prepareHederaVault(hedera, config, compiled, rpc, now)).mint.simulation, 'executor-mint');
  await assert.rejects(
    prepareHederaVault(hedera, { ...config, mint: { ...mint, feeTinybars: '101' } }, compiled, rpc, now),
    /different mint/
  );
});
