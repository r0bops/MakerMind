// Read the explicitly configured Ethereum v3 NFT and its underlying WETH/USDC inventory.
import { Interface, ZeroAddress, getAddress, isHexString, toQuantity } from 'ethers';
import { ethereumMainnetRpc, readEthereumBlock } from './ethereum-mainnet.mjs';
import { TRADING_MARKETS } from './uniswap-trading-api.mjs';
import { valueV3Lifecycle } from './uniswap-v3-lifecycle.mjs';
import { sdkV3Position } from './uniswap-sdk.mjs';

const manager = '0xc36442b4a4522e871399cd717abdd847ab11fe88';
const factory = '0x1f98431c8ad98523631ae4a59f267346ea31f984';
const market = TRADING_MARKETS['ethereum-weth-usdc'];
const abi = new Interface([
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function positions(uint256 tokenId) view returns (uint96 nonce,address operator,address token0,address token1,uint24 fee,int24 tickLower,int24 tickUpper,uint128 liquidity,uint256 feeGrowth0,uint256 feeGrowth1,uint128 owed0,uint128 owed1)',
  'function factory() view returns (address)', 'function getPool(address,address,uint24) view returns (address)',
  'function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16,uint16,uint16,uint8,bool)',
  'function liquidity() view returns (uint128)',
]);

export async function readEthereumPosition({
  tokenId = process.env.MAKERMIND_ETHEREUM_POSITION_ID, custodian = process.env.MAKERMIND_ETHEREUM_LP_CUSTODIAN,
  blockTag = 'latest', mint, rpc = ethereumMainnetRpc, now = Date.now,
} = {}) {
  const base = { network: market.network, pair: market.pair, manager };
  if (!tokenId && !custodian) return { ...base, status: 'not-configured' };
  if (typeof tokenId !== 'string' || !/^[1-9]\d{0,77}$/.test(tokenId) || BigInt(tokenId) >= 1n << 256n ||
      !isHexString(custodian, 20) || getAddress(custodian) === ZeroAddress) throw new Error('Configure the mainnet LP token ID and expected custodian');
  const expected = getAddress(custodian);
  const block = await readEthereumBlock(rpc, blockTag);
  const tag = toQuantity(BigInt(block.number));
  const call = async (to, method, args = []) => {
    const data = abi.encodeFunctionData(method, args);
    const result = await rpc('eth_call', [{ to, data }, tag]);
    return abi.decodeFunctionResult(method, result);
  };
  const [[actualOwner], pos, [managerFactory]] = await Promise.all([
    call(manager, 'ownerOf', [tokenId]), call(manager, 'positions', [tokenId]), call(manager, 'factory'),
  ]);
  if (managerFactory.toLowerCase() !== factory || pos.token0.toLowerCase() !== market.quote.address.toLowerCase() ||
      pos.token1.toLowerCase() !== market.base.address.toLowerCase()) throw new Error('The NFT does not belong to the mainnet WETH/USDC market');
  const [pool] = await call(factory, 'getPool', [pos.token0, pos.token1, pos.fee]);
  if (pool === ZeroAddress) throw new Error('Unregistered Ethereum position pool');
  const [slot, [activeLiquidity]] = await Promise.all([call(pool, 'slot0'), call(pool, 'liquidity')]);
  const identity = { ...base, tokenId, expectedCustodian: expected, observedCustodian: actualOwner, asOf: block, pool, fee: Number(pos.fee) };
  if (actualOwner !== expected) {
    await verifyBlock();
    return { ...identity, status: 'custody-mismatch' };
  }
  const tickLower = Number(pos.tickLower), tickUpper = Number(pos.tickUpper);
  const amounts = sdkV3Position({ chainId: 1, currencies: [[pos.token0, market.quote.decimals], [pos.token1, market.base.decimals]],
    fee: pos.fee, sqrtPrice: slot.sqrtPriceX96, currentTick: Number(slot.tick), poolLiquidity: activeLiquidity,
    liquidity: pos.liquidity, tickLower, tickUpper });
  let valuation;
  if (mint) {
    if (!isHexString(mint, 32)) throw new Error('Expected the original Ethereum mint transaction hash');
    const receipt = await rpc('eth_getTransactionReceipt', [mint]);
    if (receipt?.status !== '0x1' || receipt.transactionHash !== mint || BigInt(receipt.blockNumber) > BigInt(block.number) ||
        (await readEthereumBlock(rpc, receipt.blockNumber)).hash !== receipt.blockHash) throw new Error('Unconfirmed Ethereum opening receipt');
    valuation = await valueV3Lifecycle({ rpc, head: { number: tag }, receipt, position: pos, ...amounts, sqrtPrice: slot.sqrtPriceX96,
      market: { manager, pool: pool.toLowerCase(), owner: expected.toLowerCase(), tokenId: BigInt(tokenId), mint, fee: pos.fee,
        token0: pos.token0.toLowerCase(), token1: pos.token1.toLowerCase(), quoteLabel: 'USDC', requireContinuousCustody: true } });
  }
  await verifyBlock();
  return { ...identity, status: pos.liquidity > 0n ? 'funded' : 'no-liquidity', liquidity: String(pos.liquidity),
    ...(valuation && { valuation }), tickLower, tickUpper, inRange: amounts.inRange, principal: { usdcRaw: String(amounts.amount0), wethRaw: String(amounts.amount1) },
    tokensOwed: { usdcRaw: String(pos.owed0), wethRaw: String(pos.owed1) } };

  async function verifyBlock() {
    const pinned = await readEthereumBlock(rpc, tag);
    if (pinned.hash !== block.hash) throw new Error('Ethereum position block changed during the read');
    const ageMs = now() - Date.parse(block.observedAt);
    if (blockTag === 'latest' && (ageMs < 0 || ageMs >= 120000)) throw new Error('Ethereum position block is outside its observation window');
  }
}
