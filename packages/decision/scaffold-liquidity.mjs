import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Interface, formatUnits, parseUnits } from 'ethers';
import { prepareEthereumMint, readSetupMarket, venues } from './mainnet-setup.mjs';
import { prepareHederaVault } from './mainnet-vault.mjs';
import { checkReference, rehearsalPolicy, valueUsdMicros } from './mainnet-rehearsal-policy.mjs';
import { estimateOwnerCall, price } from './scaffold-purchases.mjs';
import { networksRpc } from './scaffold-portfolio.mjs';
import { fundingRecipients } from '../../scaffold/mainnet-funding.mjs';

const factory = new Interface(['function mintFee() view returns(uint256)']);
const allowance = new Interface(['function approve(address,uint256)']);

export async function prepareLiquidity(profile, net, owner, fields) {
  const rpc = networksRpc[net],
    v = venues[net];
  const isHedera = net === 'hedera';
  const { vault, usdc, weth } = fields;
  for (const n of [usdc, weth])
    assert(typeof n === 'string' && /^\d{1,6}(\.\d{1,18})?$/.test(n), 'Enter both token amounts.');
  const caps = [parseUnits(usdc, 6), parseUnits(weth, v.decimals[1])];
  assert(
    caps.every((n) => n > 0n),
    'Both sides of the position need a positive amount.',
  );
  const [market, eth, stable] = await Promise.all([readSetupMarket(v, rpc), price('XETHZUSD'), price('USDCUSD')]);
  checkReference(market, eth, stable);
  assert(
    valueUsdMicros(caps, market, eth, stable) <= BigInt(rehearsalPolicy.venueUsdMicros),
    'Position exceeds the $25 pilot cap.',
  );
  const freshUntil = Math.min(Number(BigInt(market.head.timestamp)), eth.observedAt, stable.observedAt) + 120;
  const deadline = Number(fields.deadline || freshUntil);
  assert(
    Number.isSafeInteger(deadline) && deadline > Date.now() / 1000 && deadline <= Date.now() / 1000 + 120,
    'Mint terms expired. Start a new preview.',
  );
  const mid = Math.floor(market.currentTick / market.tickSpacing) * market.tickSpacing;
  const tickLower = Number(fields.lower ?? mid - 600),
    tickUpper = Number(fields.upper ?? mid + 600);
  const spec = {
    tickLower,
    tickUpper,
    slippageBps: 50,
    deadline,
    usdcMaxRaw: String(caps[0]),
    wethMaxRaw: String(caps[1]),
  };
  let raw,
    label,
    minimum,
    feeTinybars,
    signer = owner;
  if (!isHedera) {
    const plan = await prepareEthereumMint(market, { ...spec, owner }, rpc);
    assert(
      plan.status !== 'insufficient-inventory',
      'Insufficient USDC or WETH. Buy tokens before opening this position.',
    );
    minimum = plan.minimum;
    raw = plan.approvals[0] || plan.mint;
    label = plan.approvals.length ? 'Approve exact token allowance' : 'Open Uniswap v3 position';
  } else {
    assert(vault, 'Select your deployed Hedera MandateVault before opening a managed position.');
    const ids = await fundingRecipients(profile, vault);
    const artifact = JSON.parse(
      await readFile(new URL('../foundry/out/MandateVault.sol/MandateVault.json', import.meta.url)),
    );
    const data = await rpc('eth_call', [
      { to: market.factory, data: factory.encodeFunctionData('mintFee') },
      market.head.number,
    ]);
    const [tinycents] = factory.decodeFunctionResult('mintFee', data);
    const response = await fetch('https://mainnet-public.mirrornode.hedera.com/api/v1/network/exchangerate', {
      signal: AbortSignal.timeout(8000),
    });
    assert(response.ok, 'HBAR mint fee unavailable.');
    const { current_rate: rate } = await response.json();
    assert(rate.expiration_time > Date.now() / 1000, 'HBAR exchange rate expired.');
    const cents = BigInt(rate.cent_equivalent);
    feeTinybars = String((tinycents * BigInt(rate.hbar_equivalent) + cents - 1n) / cents + 5000000n);
    if (fields.feeTinybars) {
      assert(BigInt(fields.feeTinybars) === BigInt(feeTinybars), 'The mint fee changed. Review new mint terms.');
    }
    const mint = { ...spec, feeTinybars, ...(fields.minimum ? { minimum: fields.minimum.split(',') } : {}) };
    const plan = await prepareHederaVault(market, { owner, vault, executor: ids.agent, mint }, artifact, rpc);
    assert(plan.mint.funded, 'Insufficient USDC or WETH in the Hedera owner wallet.');
    minimum = plan.mint.minimum;
    raw = plan.mint.approvals[0];
    label = 'Approve exact token allowance';
    if (!raw && plan.mint.simulation === 'executor-mint') {
      raw = plan.mint.execute;
      signer = ids.agent;
      label = 'Submit owner-approved mint as executor';
    } else if (!raw) {
      raw = plan.mint.approve;
      label = 'Authorize exact SaucerSwap mint';
    }
  }
  if (label === 'Approve exact token allowance') {
    const [spender, amount] = allowance.decodeFunctionData('approve', raw.data);
    const index = v.tokens.findIndex((token) => token.toLowerCase() === raw.to.toLowerCase());
    assert(index >= 0, 'Unknown approval token.');
    label =
      'Set ' +
      (index ? 'WETH' : 'USDC') +
      ' allowance to ' +
      formatUnits(amount, v.decimals[index]) +
      ' for ' +
      spender;
  }
  return {
    label,
    deadline: Math.min(deadline, freshUntil),
    terms:
      'Up to ' +
      usdc +
      ' USDC + ' +
      weth +
      ' WETH. Minimums ' +
      formatUnits(minimum[0], 6) +
      ' USDC + ' +
      formatUnits(minimum[1], v.decimals[1]) +
      ' WETH. Ticks ' +
      tickLower +
      ' to ' +
      tickUpper +
      '. Custody ' +
      (isHedera ? vault : owner) +
      (isHedera ? '. Mint fee cap ' + formatUnits(feeTinybars, 8) + ' HBAR' : '') +
      '.',
    mintTerms: {
      lower: tickLower,
      upper: tickUpper,
      deadline,
      ...(isHedera ? { minimum: minimum.join(','), feeTinybars } : {}),
    },
    ...(await estimateOwnerCall(rpc, v.chainId, signer, raw)),
  };
}
