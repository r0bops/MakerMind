// Read both production LP venues and prepare unsigned owner setup transactions.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Interface, ZeroAddress, getAddress, isHexString, keccak256 } from 'ethers';
import { sha256 } from './trail.mjs';
import { checkReference, rehearsalPolicy, valueUsdMicros } from './mainnet-rehearsal-policy.mjs';
import { readKrakenTrade } from './kraken-trade.mjs';
import { ASSETS } from '../dashboard/lib/assets.js';
import { readEthereumPosition } from './ethereum-position.mjs';
import { prepareHederaVault } from './mainnet-vault.mjs';
import { hederaAddress } from './hedera-market.mjs';
import { ethereumMainnetRpc } from './ethereum-mainnet.mjs';
import { sdkPositionAmounts, sdkV3AddLiquidity } from './uniswap-sdk.mjs';

const eth = ASSETS.eth.venues.uniswap,
  hts = ASSETS.eth.venues.saucerswap;
export const venues = {
  ethereum: {
    chainId: 1,
    manager: '0xc36442b4a4522e871399cd717abdd847ab11fe88',
    factory: eth.factory,
    pool: eth.pool,
    tokens: [eth.quoteToken, eth.token],
    decimals: [6, 18],
    fee: eth.fee,
  },
  hedera: {
    chainId: 295,
    manager: hederaAddress('0.0.4053945'),
    nft: hederaAddress('0.0.4054027'),
    factory: hederaAddress('0.0.3946833'),
    pool: hts.address,
    tokens: [hederaAddress(hts.quoteToken), hederaAddress(hts.token)],
    decimals: [6, 8],
    fee: hts.fee,
  },
};
const abi = new Interface([
  'function factory() view returns(address)',
  'function getPool(address,address,uint24) view returns(address)',
  'function token0() view returns(address)',
  'function token1() view returns(address)',
  'function fee() view returns(uint24)',
  'function decimals() view returns(uint8)',
  'function tickSpacing() view returns(int24)',
  'function liquidity() view returns(uint128)',
  'function slot0() view returns(uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function allowance(address,address) view returns(uint256)',
  'function balanceOf(address) view returns(uint256)',
  'function approve(address,uint256) returns(bool)',
]);
const callAt =
  (rpc, block) =>
  async (to, method, args = []) =>
    abi.decodeFunctionResult(
      method,
      await rpc('eth_call', [{ to, data: abi.encodeFunctionData(method, args) }, block])
    );
const same = (a, b) => getAddress(a) === getAddress(b);
function ownerAddress(value) {
  assert(isHexString(value, 20) && getAddress(value) !== ZeroAddress, 'Supply a nonzero mainnet owner address');
  return getAddress(value);
}
function assertFresh(head, now) {
  const age = now() - Number(BigInt(head.timestamp)) * 1000;
  assert(Number.isSafeInteger(age) && age >= -5000 && age < 120000, 'Stale mainnet observation');
}

export async function readSetupMarket(venue, rpc, now = Date.now) {
  const [chain, head] = await Promise.all([rpc('eth_chainId', []), rpc('eth_getBlockByNumber', ['latest', false])]);
  assert(
    BigInt(chain) === BigInt(venue.chainId) && isHexString(head.hash, 32) && /^0x[0-9a-f]+$/i.test(head.number),
    'Wrong mainnet chain or block'
  );
  assertFresh(head, now);
  const call = callAt(rpc, head.number);
  const [
    [managerFactory],
    [registered],
    [poolFactory],
    [token0],
    [token1],
    [fee],
    [spacing],
    [liquidity],
    slot,
    [d0],
    [d1],
  ] = await Promise.all([
    call(venue.manager, 'factory'),
    call(venue.factory, 'getPool', [...venue.tokens, venue.fee]),
    call(venue.pool, 'factory'),
    ...['token0', 'token1', 'fee', 'tickSpacing', 'liquidity', 'slot0'].map((name) => call(venue.pool, name)),
    ...venue.tokens.map((token) => call(token, 'decimals')),
  ]);
  assert(
    same(managerFactory, venue.factory) && same(poolFactory, venue.factory) && same(registered, venue.pool),
    'Unregistered pool or manager'
  );
  assert(
    same(token0, venue.tokens[0]) &&
      same(token1, venue.tokens[1]) &&
      Number(fee) === venue.fee &&
      Number(d0) === venue.decimals[0] &&
      Number(d1) === venue.decimals[1],
    'Wrong market terms'
  );
  assert(spacing > 0n && liquidity > 0n && slot[0] > 0n && slot[6], 'Pool unavailable');
  await verifyHead(rpc, head, now);
  return {
    ...venue,
    head: { number: head.number, hash: head.hash, timestamp: head.timestamp },
    tickSpacing: Number(spacing),
    currentTick: Number(slot[1]),
    sqrtPriceX96: String(slot[0]),
    liquidity: String(liquidity),
  };
}
async function verifyHead(rpc, head, now) {
  assert.equal(
    (await rpc('eth_getBlockByNumber', [head.number, false])).hash,
    head.hash,
    'Mainnet observation changed'
  );
  assertFresh(head, now);
}

export async function prepareEthereumMint(market, config, rpc, now = Date.now) {
  const owner = ownerAddress(config.owner);
  let { tickLower, tickUpper } = config;
  const { slippageBps, deadline, tokenId } = config;
  let existingPrincipal = ['0', '0'];
  if (tokenId !== undefined) {
    assert(typeof tokenId === 'string' && /^[1-9]\d*$/.test(tokenId), 'Expected an existing NFT serial');
    const position = await readEthereumPosition({ tokenId, custodian: owner, blockTag: market.head.number, rpc, now });
    assert(
      position.status === 'funded' && same(position.pool, market.pool) && position.asOf.hash === market.head.hash,
      'Wrong Uniswap position, custody or block'
    );
    ({ tickLower, tickUpper } = position);
    existingPrincipal = [position.principal.usdcRaw, position.principal.wethRaw];
  }
  assert(
    market.chainId === 1 && same(market.manager, venues.ethereum.manager) && same(market.pool, venues.ethereum.pool),
    'Expected Ethereum WETH/USDC'
  );
  assert(
    [tickLower, tickUpper].every((t) => Number.isInteger(t) && Math.abs(t) <= 887272 && t % market.tickSpacing === 0) &&
      tickLower <= market.currentTick &&
      market.currentTick < tickUpper,
    'Choose a valid two-sided tick range'
  );
  assert(
    Number.isInteger(slippageBps) && slippageBps > 0 && slippageBps < 10000,
    'Supply a slippage cap in basis points'
  );
  assert(
    Number.isSafeInteger(deadline) && deadline > Math.max(now() / 1000, Number(BigInt(market.head.timestamp))),
    'Mint deadline expired'
  );
  const caps = [config.usdcMaxRaw, config.wethMaxRaw].map((n) => {
    assert(
      typeof n === 'string' && /^[1-9]\d{0,77}$/.test(n) && BigInt(n) < 1n << 256n,
      'Supply positive raw token caps'
    );
    return BigInt(n);
  });
  const mint = sdkV3AddLiquidity(market, { caps, tickLower, tickUpper, slippageBps, deadline, owner, tokenId });
  const call = callAt(rpc, market.head.number);
  const inventory = await Promise.all(
    market.tokens.map(async (token, i) => {
      const [[balance], [allowance]] = await Promise.all([
        call(token, 'balanceOf', [owner]),
        call(token, 'allowance', [owner, market.manager]),
      ]);
      return { token, required: String(mint.desired[i]), balance: String(balance), allowance: String(allowance) };
    })
  );
  const transaction = (to, data) => ({ chainId: 1, from: owner, to, data, value: '0x0' });
  const approvals = [];
  for (const asset of inventory) {
    if (BigInt(asset.allowance) === BigInt(asset.required)) continue;
    if (BigInt(asset.allowance))
      approvals.push(transaction(asset.token, abi.encodeFunctionData('approve', [market.manager, 0])));
    approvals.push(transaction(asset.token, abi.encodeFunctionData('approve', [market.manager, asset.required])));
  }
  const mintTx = transaction(market.manager, mint.calldata);
  const funded = inventory.every((a) => BigInt(a.balance) >= BigInt(a.required));
  let simulation = null;
  if (funded && !approvals.length) {
    const { chainId, ...request } = mintTx;
    const data = await rpc('eth_call', [request, market.head.number]);
    const method = tokenId ? 'increaseLiquidity' : 'mint';
    const iface = new Interface([
      'function mint((address,address,uint24,int24,int24,uint256,uint256,uint256,uint256,address,uint256)) payable returns(uint256,uint128,uint256,uint256)',
      'function increaseLiquidity((uint256,uint256,uint256,uint256,uint256,uint256)) payable returns(uint128,uint256,uint256)',
    ]);
    const decoded = iface.decodeFunctionResult(method, data);
    const [liquidity, used0, used1] = decoded.slice(-3);
    assert(
      liquidity > 0n && [used0, used1].every((n, i) => n >= mint.minimum[i] && n <= mint.desired[i]),
      'Unexpected mint simulation'
    );
    simulation = {
      tokenId: String(tokenId ?? decoded[0]),
      liquidity: String(liquidity),
      used: [String(used0), String(used1)],
    };
  }
  await verifyHead(rpc, market.head, now);
  assert(deadline > now() / 1000, 'Mint deadline expired');
  return {
    existingPrincipal,
    range: [tickLower, tickUpper],
    action: tokenId ? 'increase' : 'mint',
    tokenId,
    status: !funded ? 'insufficient-inventory' : approvals.length ? 'allowance-required' : 'simulated',
    deadline,
    inventory,
    minimum: mint.minimum.map(String),
    approvals,
    mint: mintTx,
    simulation,
  };
}

export async function prepareEthereumExit(market, config, rpc, now = Date.now) {
  const owner = ownerAddress(config.owner);
  const { tokenId, reductionBps, slippageBps, deadline } = config;
  assert(
    market.chainId === 1 && typeof tokenId === 'string' && /^[1-9]\d*$/.test(tokenId),
    'Ethereum mainnet NFT required'
  );
  assert(
    Number.isInteger(reductionBps) &&
      reductionBps > 0 &&
      reductionBps <= 10000 &&
      Number.isInteger(slippageBps) &&
      slippageBps > 0 &&
      slippageBps < 10000,
    'Supply explicit exit and slippage limits'
  );
  assert(
    Number.isSafeInteger(deadline) && deadline > Math.max(now() / 1000, Number(BigInt(market.head.timestamp))),
    'Exit deadline expired'
  );
  const position = await readEthereumPosition({ tokenId, custodian: owner, blockTag: market.head.number, rpc, now });
  assert(
    position.status === 'funded' && same(position.pool, market.pool) && position.asOf.hash === market.head.hash,
    'Wrong exit custody, pool or block'
  );
  const liquidity = (BigInt(position.liquidity) * BigInt(reductionBps)) / 10000n;
  assert(liquidity > 0n, 'Exit rounds to zero');
  const amounts = sdkPositionAmounts(liquidity, market.sqrtPriceX96, position.tickLower, position.tickUpper);
  const expected = [amounts.amount0, amounts.amount1];
  const minimum = expected.map((n) => (n * BigInt(10000 - slippageBps)) / 10000n);
  assert(
    minimum.some((n) => n > 0n),
    'Exit has no protected proceeds'
  );
  const manager = new Interface([
    'function decreaseLiquidity((uint256,uint128,uint256,uint256,uint256)) payable returns(uint256,uint256)',
    'function collect((uint256,address,uint128,uint128)) payable returns(uint256,uint256)',
    'function multicall(bytes[]) payable returns(bytes[])',
  ]);
  const max = (1n << 128n) - 1n;
  const data = manager.encodeFunctionData('multicall', [
    [
      manager.encodeFunctionData('decreaseLiquidity', [[tokenId, liquidity, ...minimum, deadline]]),
      manager.encodeFunctionData('collect', [[tokenId, owner, max, max]]),
    ],
  ]);
  const result = await rpc('eth_call', [{ from: owner, to: market.manager, data, value: '0x0' }, market.head.number]);
  const [raw] = manager.decodeFunctionResult('multicall', result);
  assert(raw.length === 2, 'Missing decrease or collect result');
  const decreased = manager.decodeFunctionResult('decreaseLiquidity', raw[0]),
    collected = manager.decodeFunctionResult('collect', raw[1]);
  assert(
    minimum.every((n, i) => decreased[i] >= n && collected[i] >= n),
    'Unprotected exit'
  );
  await verifyHead(rpc, market.head, now);
  return {
    status: 'simulated',
    tokenId,
    liquidity: String(liquidity),
    expected: expected.map(String),
    minimum: minimum.map(String),
    collected: collected.map(String),
    transaction: { chainId: 1, from: owner, to: market.manager, data, value: '0x0' },
  };
}

export function prepareVaultDeployment(market, owner, artifact) {
  assert(
    market.chainId === 295 && same(market.manager, venues.hedera.manager) && same(market.pool, venues.hedera.pool),
    'Expected Hedera WETH/USDC'
  );
  owner = ownerAddress(owner);
  const args = [owner, ...market.tokens, market.nft, market.manager, market.fee];
  const bytecode = artifact.bytecode.object;
  assert(isHexString(bytecode) && bytecode.length > 2, 'Build MandateVault first');
  return {
    chainId: 295,
    from: owner,
    value: '0x0',
    data: bytecode + new Interface(artifact.abi).encodeDeploy(args).slice(2),
    constructorArguments: args,
    creationCodeHash: keccak256(bytecode),
  };
}

export async function hederaRpc(method, params, { allowPending = false } = {}) {
  const response = await fetch(process.env.MAKERMIND_HEDERA_MAINNET_RPC_URL || 'https://mainnet.hashio.io/api', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!response.ok) throw new Error('Hedera RPC HTTP ' + response.status);
  const result = await response.json();
  if (result.error) {
    const limited = result.error.code === -32005 || /rate.?limit|too many requests/i.test(result.error.message ?? '');
    throw new Error(limited ? 'Hedera RPC HTTP 429' : 'Hedera RPC failed for ' + method);
  }
  if (result.result == null && !(allowPending && result.result === null)) throw new Error('Hedera RPC failed for ' + method);
  return result.result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    const fromProfile = args[0] === '--operator';
    if (fromProfile) args.shift();
    const [file, option, ...extra] = args;
    assert(
      !extra.length && (!option || option === '--reserve'),
      'Use npm run mainnet:setup -- [--operator] [action-config.json [--reserve]]'
    );
    const terms = file ? JSON.parse(readFileSync(file)) : {};
    let config = terms, identities;
    if (fromProfile) {
      const { readPilotIdentities, pilotConfig } = await import('../../scaffold/operator-profile.mjs');
      identities = await readPilotIdentities();
      config = pilotConfig(identities, terms);
    }
    const [hedera, ethereum] = await Promise.all([
      readSetupMarket(venues.hedera, hederaRpc),
      readSetupMarket(venues.ethereum, ethereumMainnetRpc),
    ]);
    const result = { mode: 'unsigned-rehearsal', policy: rehearsalPolicy, markets: { hedera, ethereum } };
    if (identities) result.accounts = identities;
    const [ethTrade, usdcTrade] = await Promise.all(['XETHZUSD', 'USDCUSD'].map((pair) => readKrakenTrade(pair)));
    result.references = { ethTrade, usdcTrade };
    const qualify = () => ({
      hedera: checkReference(hedera, ethTrade, usdcTrade),
      ethereum: checkReference(ethereum, ethTrade, usdcTrade),
    });
    result.priceChecks = qualify();
    if (config.hedera) {
      const artifact = JSON.parse(
        readFileSync(new URL('../foundry/out/MandateVault.sol/MandateVault.json', import.meta.url))
      );
      if (config.hedera.vault)
        result.hederaVault = await prepareHederaVault(hedera, config.hedera, artifact, hederaRpc);
      else result.hederaDeployment = prepareVaultDeployment(hedera, config.hedera.owner, artifact);
    }
    if (config.ethereum?.action === 'decrease') {
      result.ethereumExit = await prepareEthereumExit(ethereum, config.ethereum, ethereumMainnetRpc);
      assert(
        valueUsdMicros(result.ethereumExit.expected, ethereum, ethTrade, usdcTrade) <=
          BigInt(rehearsalPolicy.moveUsdMicros),
        'Ethereum exit exceeds the rehearsal move cap'
      );
    } else if (config.ethereum) {
      assert(config.ethereum.action === undefined, 'Unknown Ethereum action');
      result.ethereumMint = await prepareEthereumMint(ethereum, config.ethereum, ethereumMainnetRpc);
    }
    if (result.ethereumMint) {
      const add = result.ethereumMint;
      const maxima = [config.ethereum.usdcMaxRaw, config.ethereum.wethMaxRaw];
      const finalPrincipal = maxima.map((n, i) => BigInt(n) + BigInt(add.existingPrincipal[i]));
      assert(
        valueUsdMicros(finalPrincipal, ethereum, ethTrade, usdcTrade) <= BigInt(rehearsalPolicy.venueUsdMicros),
        'Ethereum position exceeds the venue cap'
      );
      if (add.action === 'increase')
        assert(
          valueUsdMicros(maxima, ethereum, ethTrade, usdcTrade) <= BigInt(rehearsalPolicy.moveUsdMicros),
          'Increase exceeds move cap'
        );
    }
    if (result.hederaVault?.mint) {
      const { usdcMaxRaw, wethMaxRaw } = config.hedera.mint;
      assert(
        valueUsdMicros([usdcMaxRaw, wethMaxRaw], hedera, ethTrade, usdcTrade) <= BigInt(rehearsalPolicy.venueUsdMicros),
        'Hedera mint exceeds venue cap'
      );
    }
    if (result.hederaVault?.reduction) {
      assert(
        valueUsdMicros(result.hederaVault.reduction.expected, hedera, ethTrade, usdcTrade) <=
          BigInt(rehearsalPolicy.moveUsdMicros),
        'Reduction exceeds move cap'
      );
    }
    if (config.rebalance === true) {
      const from = result.hederaVault?.reduction,
        to = result.ethereumMint;
      assert(
        from && to?.action === 'increase',
        'Supply a funded Hedera source and an existing Ethereum destination NFT'
      );
      assert(config.ethereum.deadline === config.hedera.reduction.deadline, 'Use one deadline for the two legs');
      const [usdc, weth] = to.inventory.map((a) => BigInt(a.required));
      assert(
        usdc <= BigInt(from.minimum[0]) && weth <= BigInt(from.minimum[1]) * 10n ** 10n,
        'Ethereum increase exceeds the protected source token amounts'
      );
      const { attachPilotFeeCaps, scoreMainnetShift } = await import('./mainnet-decision.mjs');
      result.feeEnvelope = await attachPilotFeeCaps(result, {
        hedera: hederaRpc,
        ethereum: ethereumMainnetRpc,
        hbarTrade: await readKrakenTrade('HBARUSD'),
      });
      result.quant =
        to.status === 'simulated' ? scoreMainnetShift(result, BigInt(result.feeEnvelope.totalUsdMicros)) : null;
      result.rebalance = {
        mode: 'pre-funded inventory',
        status: 'unsigned-proposal',
        sourceBlock: hedera.head.hash,
        destinationBlock: ethereum.head.hash,
        approvalHash: sha256(from.approve),
        executionHash: sha256(from.execute),
        increaseHash: sha256(to.mint),
        destinationStatus: to.status,
        deadline: config.ethereum.deadline,
      };
    }
    await Promise.all([
      verifyHead(hederaRpc, hedera.head, Date.now),
      verifyHead(ethereumMainnetRpc, ethereum.head, Date.now),
    ]);
    result.priceChecks = qualify();
    const deadlines = [
      Number(BigInt(hedera.head.timestamp)) + 120,
      Number(BigInt(ethereum.head.timestamp)) + 120,
      ...(result.feeEnvelope ? [result.feeEnvelope.hbarTrade.observedAt + 120] : []),
      ethTrade.observedAt + 120,
      usdcTrade.observedAt + 120,
      ...[config.ethereum?.deadline, config.hedera?.mint?.deadline, config.hedera?.reduction?.deadline].filter(
        Number.isSafeInteger
      ),
    ];
    result.validUntil = Math.min(...deadlines);
    assert(result.validUntil > Date.now() / 1000, 'Rehearsal expired');
    if (result.rebalance)
      assert(
        result.rebalance.deadline <= result.validUntil,
        'Choose a deadline within the reference and block freshness window'
      );
    if (config.reviewAgents === true) {
      assert(result.rebalance, 'Model review requires a two-venue proposal');
      const { reviewMainnetShift } = await import('./mainnet-decision.mjs');
      result.review = await reviewMainnetShift(result);
    }
    result.evidenceHash = sha256(JSON.parse(JSON.stringify(result)));
    if (option === '--reserve') {
      assert(
        result.review?.outcome === 'OWNER_REVIEW' && result.validUntil > Date.now() / 1000,
        'A current affirmative independent risk review is required to reserve'
      );
      const { withMainnetLedger, reservePilotIncrease } = await import('./mainnet-ledger.mjs');
      const reserved = await withMainnetLedger((pool) =>
        reservePilotIncrease(pool, JSON.parse(JSON.stringify(result)))
      );
      console.error('Reserved ' + reserved.amount + ' USD micro-units under ' + reserved.id);
    }
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
