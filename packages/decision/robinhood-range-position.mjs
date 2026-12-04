// Mint a MakerMind-owned Uniswap v4 position on Robinhood Chain testnet, funded with one token only.
// The faucet gives stock tokens but no USDG, so the range sits just above the market price of TSLA:
// it holds TSLA now and starts trading as soon as the price moves into it.
//
//   MAKERMIND_RHC_OWNER_KEY=0x... node packages/decision/robinhood-range-position.mjs [tsla-amount] [width-in-ticks]
import { AbiCoder, Interface, Wallet, JsonRpcProvider, parseUnits, formatUnits } from 'ethers';
import { inspectUniswapPool, robinhoodPool, robinhoodTestnetRpc } from './uniswap-v4-position.mjs';

const abi = AbiCoder.defaultAbiCoder();
const manager = new Interface(['function modifyLiquidities(bytes unlockData,uint256 deadline) payable', 'function nextTokenId() view returns (uint256)',
  'function getPositionLiquidity(uint256 tokenId) view returns (uint128)', 'function ownerOf(uint256 tokenId) view returns (address)']);
const erc20 = new Interface(['function approve(address spender,uint256 amount) returns (bool)', 'function allowance(address owner,address spender) view returns (uint256)']);
const permit2 = new Interface(['function approve(address token,address spender,uint160 amount,uint48 expiration)']);

const key = process.env.MAKERMIND_RHC_OWNER_KEY;
if (!key) throw new Error('Set MAKERMIND_RHC_OWNER_KEY to a funded Robinhood Chain testnet key');
const provider = new JsonRpcProvider(process.env.MAKERMIND_RHC_RPC_URL ?? 'https://rpc.testnet.chain.robinhood.com', Number(robinhoodPool.chainId), { staticNetwork: true });
const wallet = new Wallet(key, provider);
const amount = parseUnits(process.argv[2] ?? '2', 18);
const width = Number(process.argv[3] ?? 480);
const [usdg, tsla, , spacing] = robinhoodPool.key;

const { tick } = await inspectUniswapPool(robinhoodTestnetRpc);
// USDG is currency0 and TSLA is currency1, so a range below the current tick holds only TSLA.
const tickUpper = Math.floor(tick / spacing) * spacing;
const tickLower = tickUpper - width;
const sqrt = (value) => BigInt(Math.floor(Math.sqrt(1.0001 ** value) * 1e6));        // scaled by 1e6
const liquidity = amount * 1_000_000n / (sqrt(tickUpper) - sqrt(tickLower)) * 999n / 1000n;
const price = (value) => 1e12 / 1.0001 ** value;                                      // USDG per TSLA
const deadline = Math.floor(Date.now() / 1000) + 1800;

const send = async (label, to, data) => {
  const tx = await wallet.sendTransaction({ to, data });
  const receipt = await tx.wait();
  if (receipt.status !== 1) throw new Error(`${label} reverted: ${tx.hash}`);
  console.error(`${label}: ${tx.hash}`);
  return receipt;
};
const [allowance] = erc20.decodeFunctionResult('allowance', await provider.call({ to: tsla, data: erc20.encodeFunctionData('allowance', [wallet.address, robinhoodPool.permit2]) }));
if (allowance < amount) await send('approve Permit2', tsla, erc20.encodeFunctionData('approve', [robinhoodPool.permit2, amount]));
await send('permit position manager', robinhoodPool.permit2, permit2.encodeFunctionData('approve', [tsla, robinhoodPool.manager, amount, deadline]));

const [tokenId] = manager.decodeFunctionResult('nextTokenId', await provider.call({ to: robinhoodPool.manager, data: manager.encodeFunctionData('nextTokenId') }));
const mint = abi.encode(['(address,address,uint24,int24,address)', 'int24', 'int24', 'uint256', 'uint128', 'uint128', 'address', 'bytes'],
  [robinhoodPool.key, tickLower, tickUpper, liquidity, 0n, amount, wallet.address, '0x']);
const settle = abi.encode(['address', 'address'], [usdg, tsla]);
const receipt = await send('mint', robinhoodPool.manager,
  manager.encodeFunctionData('modifyLiquidities', [abi.encode(['bytes', 'bytes[]'], ['0x020d', [mint, settle]]), deadline]));

const read = async (method) => manager.decodeFunctionResult(method, await provider.call({ to: robinhoodPool.manager, data: manager.encodeFunctionData(method, [tokenId]) }))[0];
console.log(JSON.stringify({
  network: 'Robinhood Chain testnet', chainId: Number(robinhoodPool.chainId), pool: robinhoodPool.id, positionManager: robinhoodPool.manager,
  owner: wallet.address, tokenId: tokenId.toString(), liquidity: (await read('getPositionLiquidity')).toString(), ownerOf: await read('ownerOf'),
  tickAtMint: tick, tickLower, tickUpper, tslaDeposited: formatUnits(amount, 18), usdgDeposited: '0',
  rangeUsdgPerTsla: [Number(price(tickUpper).toFixed(2)), Number(price(tickLower).toFixed(2))],
  transaction: receipt.hash, block: receipt.blockNumber, explorer: `https://explorer.testnet.chain.robinhood.com/tx/${receipt.hash}`,
}, null, 2));
