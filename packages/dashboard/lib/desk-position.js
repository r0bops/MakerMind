// Opens a real SaucerSwap V2 position from the owner's own wallet, in the mNVDA / mUSD pool on Hedera testnet.
import { Contract, Interface } from 'ethers';
import { CAPITAL_TOKEN, hederaAddress } from '../../decision/desk-capital.mjs';
import { testnet } from './judge-wallet';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const { pool } = CAPITAL_TOKEN;
const erc20 = ['function approve(address,uint256) returns (bool)'];
const poolAbi = ['function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)'];
const factoryAbi = ['function mintFee() view returns (uint256)'];
const manager = new Interface(['function multicall(bytes[]) payable returns (bytes[])', 'function refundETH() payable',
  'function mint((address token0,address token1,uint24 fee,int24 tickLower,int24 tickUpper,uint256 amount0Desired,uint256 amount1Desired,uint256 amount0Min,uint256 amount1Min,address recipient,uint256 deadline)) payable returns (uint256,uint128,uint256,uint256)']);
const explorer = (hash) => `https://hashscan.io/testnet/transaction/${hash}`;
export const positionLink = (serial) => `https://hashscan.io/testnet/token/${pool.positionNft}/${serial}`;

// The relay's estimate is used with room to spare; Hedera refunds most of what is not used.
async function send(signer, tx, fallbackGas) {
  let gasLimit = fallbackGas;
  try { gasLimit = (await signer.estimateGas(tx)) * 13n / 10n; } catch { /* Keep the fallback. */ }
  const sent = await signer.sendTransaction({ ...tx, gasLimit });
  const receipt = await sent.wait(1, 120_000);
  if (receipt?.status !== 1) throw new Error('A transaction did not confirm on Hedera.');
  return receipt.hash;
}

/** Approves both tokens and mints one position of ±`halfWidth` around the pool price. `dollars` and `asset` are whole-token amounts. */
export async function openSaucerPosition(wallet, { dollars, asset, halfWidth = 0.03 }, onStep = () => {}) {
  const provider = testnet();
  try {
    const signer = wallet.connect(provider);
    const units = (value, decimals) => BigInt(Math.floor(value * 10 ** decimals));
    const amounts = { [CAPITAL_TOKEN.token]: units(dollars, CAPITAL_TOKEN.decimals), [CAPITAL_TOKEN.asset.token]: units(asset, CAPITAL_TOKEN.asset.decimals) };
    const managerAddress = hederaAddress(pool.manager);
    onStep('Allowing SaucerSwap to use your mUSD');
    await send(signer, { to: hederaAddress(pool.token0), data: new Interface(erc20).encodeFunctionData('approve', [managerAddress, amounts[pool.token0]]) }, 1_000_000n);
    onStep('Allowing SaucerSwap to use your mNVDA');
    await send(signer, { to: hederaAddress(pool.token1), data: new Interface(erc20).encodeFunctionData('approve', [managerAddress, amounts[pool.token1]]) }, 1_000_000n);

    onStep('Opening your position on SaucerSwap');
    const [[, tick], tinycents, rate] = await Promise.all([new Contract(pool.address, poolAbi, provider).slot0(),
      new Contract(hederaAddress(pool.factory), factoryAbi, provider).mintFee(), fetch(`${MIRROR}/network/exchangerate`).then((response) => response.json())]);
    const centre = Math.round(Number(tick) / pool.tickSpacing) * pool.tickSpacing;
    const width = Math.max(pool.tickSpacing, Math.round(Math.log(1 + halfWidth) / Math.log(1.0001) / pool.tickSpacing) * pool.tickSpacing);
    const cents = BigInt(rate.current_rate.cent_equivalent);
    const feeTinybars = (tinycents * BigInt(rate.current_rate.hbar_equivalent) + cents - 1n) / cents + 5_000_000n;
    const mint = manager.encodeFunctionData('mint', [[hederaAddress(pool.token0), hederaAddress(pool.token1), pool.fee, centre - width, centre + width,
      amounts[pool.token0], amounts[pool.token1], 0, 0, wallet.address, Math.floor(Date.now() / 1000) + 300]]);
    const hash = await send(signer, { to: managerAddress, value: feeTinybars * 10_000_000_000n,
      data: manager.encodeFunctionData('multicall', [[mint, manager.encodeFunctionData('refundETH')]]) }, 1_500_000n);

    onStep('Finding your position on Hedera');
    let serial = null;
    for (let attempt = 0; attempt < 10 && serial == null; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      const listing = await fetch(`${MIRROR}/accounts/${wallet.address}/nfts?token.id=${pool.positionNft}&order=desc&limit=1`).then((response) => response.json()).catch(() => null);
      serial = listing?.nfts?.[0]?.serial_number ?? null;
    }
    return { venue: pool.venue, pool: pool.id, serial, transaction: explorer(hash), range: [centre - width, centre + width], dollars, asset };
  } finally { provider.destroy(); }
}
