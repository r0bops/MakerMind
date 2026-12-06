// On-chain actions on the owner's two real positions, signed by the owner's own wallet:
// take liquidity out, put it back, and carry tokens between Hedera and Ethereum Sepolia.
import { Contract, Interface, JsonRpcProvider } from 'ethers';
import { CAPITAL_TOKEN, hederaAddress } from '../../decision/desk-capital.mjs';

const { pool, sepolia } = CAPITAL_TOKEN;
const MAX128 = 2n ** 128n - 1n;
const erc20 = new Interface(['function approve(address,uint256) returns (bool)', 'function transfer(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)']);
const manager = new Interface([
  'function multicall(bytes[]) payable returns (bytes[])', 'function refundETH() payable',
  'function decreaseLiquidity((uint256 tokenId,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline)) payable returns (uint256,uint256)',
  'function collect((uint256 tokenId,address recipient,uint128 amount0Max,uint128 amount1Max)) payable returns (uint256,uint256)',
  'function increaseLiquidity((uint256 tokenId,uint256 amount0Desired,uint256 amount1Desired,uint256 amount0Min,uint256 amount1Min,uint256 deadline)) payable returns (uint128,uint256,uint256)',
]);
const saucerPositions = new Interface(['function positions(uint256) view returns (address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)']);
const uniswapPositions = new Interface(['function positions(uint256) view returns (uint96,address,address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)']);

// The two venues with a real position. `usd` and `asset` are the token addresses on that chain.
export const REAL = {
  saucerswap: { name: 'SaucerSwap', chain: 'Hedera', manager: hederaAddress(pool.manager), usd: hederaAddress(CAPITAL_TOKEN.token), asset: hederaAddress(CAPITAL_TOKEN.asset.token),
    relay: hederaAddress(CAPITAL_TOKEN.faucet), provider: () => new JsonRpcProvider('https://testnet.hashio.io/api', 296, { staticNetwork: true }),
    tx: (hash) => `https://hashscan.io/testnet/transaction/${hash}`, liquidity: (result) => saucerPositions.decodeFunctionResult('positions', result)[5], positions: saucerPositions,
    gas: { approve: 1_000_000n, change: 1_600_000n, transfer: 1_000_000n } },
  uniswap: { name: 'Uniswap', chain: 'Ethereum Sepolia', manager: sepolia.positionManager, usd: sepolia.usd, asset: sepolia.asset, relay: sepolia.faucet,
    provider: () => new JsonRpcProvider(sepolia.rpc, sepolia.chainId, { staticNetwork: true }),
    tx: (hash) => `https://sepolia.etherscan.io/tx/${hash}`, liquidity: (result) => uniswapPositions.decodeFunctionResult('positions', result)[7], positions: uniswapPositions,
    gas: { approve: 600_000n, change: 8_000_000n, transfer: 600_000n } },
};
// SaucerSwap charges its mint fee, about one test HBAR, on every addition of liquidity. Anything over is refunded.
async function saucerFee(provider) {
  const [tinycents, rate] = await Promise.all([new Contract(hederaAddress(pool.factory), ['function mintFee() view returns (uint256)'], provider).mintFee(),
    fetch('https://testnet.mirrornode.hedera.com/api/v1/network/exchangerate').then((response) => response.json())]);
  const cents = BigInt(rate.current_rate.cent_equivalent);
  return ((tinycents * BigInt(rate.current_rate.hbar_equivalent) + cents - 1n) / cents + 5_000_000n) * 10_000_000_000n;
}
const token0 = (venue) => (venue === 'saucerswap' ? hederaAddress(pool.token0) : sepolia.token0);
const UNIT = 10 ** CAPITAL_TOKEN.decimals;
export const whole = (units) => Number(units) / UNIT;

async function confirm(signer, tx, gasLimit) {
  // Hedera charges for most of the gas limit, so use the relay's estimate when it gives one.
  let limit = gasLimit;
  if ((await signer.provider.getNetwork()).chainId === 296n) { try { limit = (await signer.estimateGas(tx)) * 13n / 10n; } catch { /* keep the fixed limit */ } }
  const receipt = await (await signer.sendTransaction({ ...tx, gasLimit: limit })).wait(1, 180_000);
  if (receipt?.status !== 1) throw new Error('A transaction did not confirm.');
  return receipt;
}
async function held(provider, venue, address) {
  const read = (token) => new Contract(token, erc20, provider).balanceOf(address);
  const [usd, asset] = await Promise.all([read(REAL[venue].usd), read(REAL[venue].asset)]);
  return { usd, asset };
}
export async function readLiquidity(venue, id) {
  const provider = REAL[venue].provider();
  try { return REAL[venue].liquidity(await provider.call({ to: REAL[venue].manager, data: REAL[venue].positions.encodeFunctionData('positions', [id]) })); }
  finally { provider.destroy(); }
}

/** Removes `fraction` of the position's liquidity and collects the tokens to the wallet. Returns what arrived, in base units. */
export async function withdraw(wallet, venue, id, fraction) {
  const provider = REAL[venue].provider();
  try {
    const signer = wallet.connect(provider);
    const before = await held(provider, venue, wallet.address);
    // A public RPC can answer from a node that is a block behind. If the amount no longer fits, read again and retry.
    let receipt, total, liquidity;
    for (let attempt = 0; ; attempt += 1) {
      total = REAL[venue].liquidity(await provider.call({ to: REAL[venue].manager, data: REAL[venue].positions.encodeFunctionData('positions', [id]) }));
      liquidity = total * BigInt(Math.round(Math.min(1, Math.max(0, fraction)) * 1_000_000)) / 1_000_000n;
      if (liquidity <= 0n) throw new Error(`The ${REAL[venue].name} position has no liquidity to withdraw.`);
      try {
        receipt = await confirm(signer, { to: REAL[venue].manager, data: manager.encodeFunctionData('multicall', [[
          manager.encodeFunctionData('decreaseLiquidity', [[id, liquidity, 0, 0, Math.floor(Date.now() / 1000) + 600]]),
          manager.encodeFunctionData('collect', [[id, wallet.address, MAX128, MAX128]])]]) }, REAL[venue].gas.change);
        break;
      } catch (error) { if (attempt >= 2) throw error; await new Promise((resolve) => setTimeout(resolve, 4000)); }
    }
    let after = await held(provider, venue, wallet.address);
    for (let attempt = 0; attempt < 6 && after.usd === before.usd && after.asset === before.asset; attempt += 1) { await new Promise((resolve) => setTimeout(resolve, 1500)); after = await held(provider, venue, wallet.address); }
    return { venue, hash: receipt.hash, link: REAL[venue].tx(receipt.hash), usd: after.usd - before.usd, asset: after.asset - before.asset, remaining: total - liquidity };
  } finally { provider.destroy(); }
}

/** Adds tokens to the position. `usd` and `asset` are base units; anything the range cannot take stays in the wallet. */
export async function deposit(wallet, venue, id, { usd, asset }) {
  const provider = REAL[venue].provider();
  try {
    const signer = wallet.connect(provider);
    const amounts = { [REAL[venue].usd]: usd, [REAL[venue].asset]: asset };
    for (const token of [REAL[venue].usd, REAL[venue].asset]) if (amounts[token] > 0n) await confirm(signer, { to: token, data: erc20.encodeFunctionData('approve', [REAL[venue].manager, amounts[token]]) }, REAL[venue].gas.approve);
    const first = token0(venue), second = first === REAL[venue].usd ? REAL[venue].asset : REAL[venue].usd;
    const increase = manager.encodeFunctionData('increaseLiquidity', [[id, amounts[first], amounts[second], 0, 0, Math.floor(Date.now() / 1000) + 600]]);
    const receipt = await confirm(signer, venue === 'saucerswap'
      ? { to: REAL[venue].manager, value: await saucerFee(provider), data: manager.encodeFunctionData('multicall', [[increase, manager.encodeFunctionData('refundETH')]]) }
      : { to: REAL[venue].manager, data: increase }, REAL[venue].gas.change);
    return { venue, hash: receipt.hash, link: REAL[venue].tx(receipt.hash) };
  } finally { provider.destroy(); }
}

/** Everything the wallet holds idle on that chain, less a little dust. */
export async function idle(wallet, venue) {
  const provider = REAL[venue].provider();
  try { return await held(provider, venue, wallet.address); } finally { provider.destroy(); }
}

/** Sends tokens to the MakerMind relayer on one chain; the relayer issues the same amounts to the same wallet on the other. */
export async function bridge(wallet, from, { usd, asset }, request = fetch) {
  const provider = REAL[from].provider();
  try {
    const signer = wallet.connect(provider);
    const hashes = [];
    for (const [token, amount] of [[REAL[from].usd, usd], [REAL[from].asset, asset]]) {
      if (amount <= 0n) continue;
      hashes.push((await confirm(signer, { to: token, data: erc20.encodeFunctionData('transfer', [REAL[from].relay, amount]) }, REAL[from].gas.transfer)).hash);
    }
    const response = await request('/api/desk/bridge', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from, address: wallet.address, hashes }) });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'The relayer did not deliver the tokens.');
    return { from, sent: hashes.map((hash) => REAL[from].tx(hash)), ...body, usd: BigInt(body.usd), asset: BigInt(body.asset) };
  } finally { provider.destroy(); }
}
