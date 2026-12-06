// Verify the compiled vault and its owner before preparing owner/executor calls.
import assert from 'node:assert/strict';
import { AbiCoder, Interface, ZeroAddress, ZeroHash, getAddress, isHexString, keccak256, toQuantity } from 'ethers';
import { MINT_TERMS } from './range-receipt.mjs';
import { sdkPositionAmounts, sdkV3DepositAmounts } from './uniswap-sdk.mjs';

const positionAbi = new Interface([
  'function ownerOf(uint256) view returns(address)',
  'function positions(uint256) view returns(address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)',
]);
const addr = (value) => {
  assert(isHexString(value, 20) && getAddress(value) !== ZeroAddress, 'Supply nonzero mainnet addresses');
  return getAddress(value);
};

function protectedMinimum(expected, bps, saved) {
  const floor = expected.map((n) => (n * BigInt(10000 - bps)) / 10000n);
  if (saved === undefined) return floor;
  assert(
    Array.isArray(saved) &&
      saved.length === 2 &&
      saved.every(
        (n, i) => typeof n === 'string' && /^\d+$/.test(n) && BigInt(n) >= floor[i] && BigInt(n) <= expected[i]
      ),
    'Original minimum outside the current slippage limits'
  );
  return saved.map(BigInt);
}

export function verifyVaultRuntime(runtime, compiled) {
  assert(isHexString(runtime) && runtime.length === compiled.object.length, 'Unexpected MandateVault runtime');
  const actual = Buffer.from(runtime.slice(2), 'hex'),
    expected = Buffer.from(compiled.object.slice(2), 'hex');
  // The constructor embeds these values. Each is independently checked by its getter below.
  for (const ref of Object.values(compiled.immutableReferences).flat())
    actual.fill(0, ref.start, ref.start + ref.length);
  assert(actual.equals(expected), 'Unexpected MandateVault code');
}

export async function prepareHederaVault(market, config, artifact, rpc, now = Date.now) {
  const owner = addr(config.owner),
    vault = addr(config.vault),
    executor = addr(config.executor);
  assert(new Set([owner, vault, executor]).size === 3, 'Separate the owner, vault and executor');
  assert(market.chainId === 295, 'Hedera mainnet is required');
  const abi = new Interface(artifact.abi);
  const tag = market.head.number;
  async function call(to, iface, method, args = []) {
    return iface.decodeFunctionResult(
      method,
      await rpc('eth_call', [{ to, data: iface.encodeFunctionData(method, args) }, tag])
    );
  }
  const contractRead = async (method) => (await call(vault, abi, method))[0];
  verifyVaultRuntime(await rpc('eth_getCode', [vault, tag]), artifact.deployedBytecode);
  const [actualOwner, t0, t1, nft, manager, fee, actualExecutor, inactive, heartbeat] = await Promise.all(
    [
      'owner',
      'token0',
      'token1',
      'positionNft',
      'positionManager',
      'feeTier',
      'executor',
      'withdrawOnly',
      'heartbeatDeadline',
    ].map(contractRead)
  );
  assert.deepEqual(
    [actualOwner, t0, t1, nft, manager].map(getAddress),
    [owner, ...market.tokens, market.nft, market.manager].map(getAddress),
    'Unexpected vault custody or assets'
  );
  assert(Number(fee) === market.fee, 'Unexpected vault fee');
  assert(actualExecutor === ZeroAddress || actualExecutor === executor, 'A different executor controls the vault');
  const transaction = (from, method, args = []) => ({
    chainId: 295,
    from,
    to: vault,
    value: '0x0',
    data: abi.encodeFunctionData(method, args),
  });
  const setup = { associateAssets: transaction(owner, 'associateAssets') };
  if (actualExecutor === ZeroAddress) setup.setExecutor = transaction(owner, 'setExecutor', [executor]);
  if (inactive && config.heartbeatSeconds !== undefined) {
    const timeout = config.heartbeatSeconds;
    assert(Number.isInteger(timeout) && timeout >= 30 && timeout <= 86400, 'Heartbeat must be 30 to 86400 seconds');
    setup.startHeartbeat = transaction(owner, 'startHeartbeat', [timeout]);
  }
  const result = {
    owner,
    vault,
    executor: actualExecutor,
    withdrawOnly: inactive,
    heartbeatDeadline: String(heartbeat),
    setup,
  };
  if (config.mint) {
    assert(
      !config.reduction && !inactive && actualExecutor === executor,
      'A mint needs an active executor and heartbeat'
    );
    const { tickLower, tickUpper, usdcMaxRaw, wethMaxRaw, slippageBps, deadline, feeTinybars } = config.mint;
    assert(
      [tickLower, tickUpper].every(
        (t) => Number.isInteger(t) && Math.abs(t) <= 887272 && t % market.tickSpacing === 0
      ) &&
        tickLower <= market.currentTick &&
        market.currentTick < tickUpper,
      'Expected a two-sided SaucerSwap tick range'
    );
    assert(
      [usdcMaxRaw, wethMaxRaw, feeTinybars].every(
        (n) => typeof n === 'string' && /^[1-9]\d{0,18}$/.test(n) && BigInt(n) <= 2n ** 63n - 1n
      ),
      'Invalid HTS amount or tinybar fee'
    );
    assert(Number.isInteger(slippageBps) && slippageBps > 0 && slippageBps < 10000, 'Invalid mint slippage');
    assert(
      Number.isSafeInteger(deadline) &&
        deadline > Math.max(now() / 1000, Number(BigInt(market.head.timestamp))) &&
        BigInt(deadline) <= heartbeat,
      'Mint deadline outside heartbeat'
    );
    const caps = [BigInt(usdcMaxRaw), BigInt(wethMaxRaw)];
    const expected = sdkV3DepositAmounts(market, { tickLower, tickUpper, caps });
    const minimum = protectedMinimum(expected, slippageBps, config.mint.minimum);
    assert(
      minimum.every((n) => n > 0n),
      'Mint needs positive minimum amounts'
    );
    const terms = [tickLower, tickUpper, ...caps, ...minimum, BigInt(feeTinybars), deadline];
    const [current, approved] = await Promise.all([contractRead('mintNonce'), contractRead('approvedMint')]);
    const nonce = approved === ZeroHash ? current + 1n : current;
    const digest = keccak256(
      AbiCoder.defaultAbiCoder().encode(['uint256', 'address', 'uint256', MINT_TERMS], [295, vault, nonce, terms])
    );
    assert(approved === ZeroHash || approved === digest, 'A different mint is pending');
    const approve = transaction(owner, 'approveMint', [nonce, terms]),
      execute = transaction(executor, 'executeMint', [nonce, terms]);
    // Solidity observes HBAR value in tinybars. JSON-RPC accepts 18-decimal weibars.
    execute.value = toQuantity(BigInt(feeTinybars) * 10000000000n);
    const erc20 = new Interface([
      'function allowance(address,address) view returns(uint256)',
      'function balanceOf(address) view returns(uint256)',
      'function approve(address,uint256) returns(bool)',
    ]);
    const inventory = await Promise.all(
      market.tokens.map(async (token, i) => {
        const [[balance], [allowance]] = await Promise.all([
          call(token, erc20, 'balanceOf', [owner]),
          call(token, erc20, 'allowance', [owner, vault]),
        ]);
        return { token, required: String(caps[i]), balance: String(balance), allowance: String(allowance) };
      })
    );
    const approvals = inventory
      .filter((a) => BigInt(a.allowance) !== BigInt(a.required))
      .flatMap((a) =>
        (BigInt(a.allowance) ? ['0', a.required] : [a.required]).map((n) => ({
          chainId: 295,
          from: owner,
          to: a.token,
          value: '0x0',
          data: erc20.encodeFunctionData('approve', [vault, n]),
        }))
      );
    const funded = inventory.every((a) => BigInt(a.balance) >= BigInt(a.required));
    const ownerStage = approved === ZeroHash;
    const { from, to, data, value } = ownerStage ? approve : execute;
    let simulation = 'inventory-or-allowance-required';
    if (ownerStage || (funded && !approvals.length)) {
      abi.decodeFunctionResult(
        ownerStage ? 'approveMint' : 'executeMint',
        await rpc('eth_call', [{ from, to, data, value }, tag])
      );
      simulation = ownerStage ? 'owner-approval' : 'executor-mint';
    }
    result.mint = {
      digest,
      nonce: String(nonce),
      inventory,
      funded,
      approvals,
      approve,
      execute,
      simulation,
      minimum: minimum.map(String),
    };
  }
  if (!config.reduction) return result;
  assert(!inactive && actualExecutor === executor, 'Active restricted executor and heartbeat required for reduction');
  const { serial, reductionBps, slippageBps, deadline } = config.reduction;
  assert(typeof serial === 'string' && /^[1-9]\d*$/.test(serial), 'Invalid LP serial');
  assert(
    Number.isInteger(reductionBps) &&
      reductionBps > 0 &&
      reductionBps <= 10000 &&
      Number.isInteger(slippageBps) &&
      slippageBps > 0 &&
      slippageBps < 10000,
    'Supply reduction and slippage limits in basis points'
  );
  assert(
    Number.isSafeInteger(deadline) &&
      deadline > Math.max(now() / 1000, Number(BigInt(market.head.timestamp))) &&
      BigInt(deadline) <= heartbeat,
    'Deadline outside the heartbeat'
  );
  const [[holder], position, nonce, approved] = await Promise.all([
    call(nft, positionAbi, 'ownerOf', [serial]),
    call(manager, positionAbi, 'positions', [serial]),
    contractRead('reductionNonce'),
    contractRead('approvedReduction'),
  ]);
  assert(
    holder === vault && position[0] === t0 && position[1] === t1 && position[2] === fee,
    'Position is outside the expected vault or pool'
  );
  const units = (position[5] * BigInt(reductionBps)) / 10000n;
  assert(units > 0n, 'Reduction rounds to zero');
  const amounts = sdkPositionAmounts(units, market.sqrtPriceX96, Number(position[3]), Number(position[4]));
  const principal = sdkPositionAmounts(position[5], market.sqrtPriceX96, Number(position[3]), Number(position[4]));
  const minimum = protectedMinimum([amounts.amount0, amounts.amount1], slippageBps, config.reduction.minimum);
  assert(
    minimum.some((n) => n > 0n),
    'Reduction has no protected proceeds'
  );
  const terms = [serial, units, ...minimum, deadline];
  const next = approved === ZeroHash ? nonce + 1n : nonce;
  const approve = transaction(owner, 'approveReduction', [next, terms]),
    execute = transaction(executor, 'executeReduction', [next, terms]);
  const digest = keccak256(
    AbiCoder.defaultAbiCoder().encode(
      ['uint256', 'address', 'bytes4', 'uint256', 'tuple(uint256,uint128,uint256,uint256,uint256)'],
      [295, vault, execute.data.slice(0, 10), next, terms]
    )
  );
  assert(approved === ZeroHash || approved === digest, 'A different reduction is pending');
  const { from, to, data } = approved === ZeroHash ? approve : execute;
  const response = await rpc('eth_call', [{ from, to, data }, tag]);
  abi.decodeFunctionResult(approved === ZeroHash ? 'approveReduction' : 'executeReduction', response);
  result.reduction = {
    serial,
    units: String(units),
    range: [Number(position[3]), Number(position[4])],
    minimum: minimum.map(String),
    expected: [String(amounts.amount0), String(amounts.amount1)],
    existingPrincipal: [String(principal.amount0), String(principal.amount1)],
    nonce: String(next),
    digest,
    approve,
    execute,
    simulation: approved === ZeroHash ? 'owner-approval' : 'executor-reduction',
  };
  return result;
}
