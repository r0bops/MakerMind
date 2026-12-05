// Size-specific executable quote for the funded Uniswap v4 position on
// Robinhood Chain testnet. The quote comes from the verified V4Quoter deployed
// against the same PoolManager as NFT 1103185; it is not an oracle estimate.
import { Interface, parseUnits, toQuantity } from 'ethers';
import { robinhoodPool, robinhoodTestnetRpc } from './uniswap-v4-position.mjs';
import { formatDecimal, parseDecimal } from './rwa-reference.mjs';

const PRICE_DECIMALS = 8;
const QUOTER = '0x4E474422826915f36597348CC183330EdD9EEF31';
const POOL_KEY = '(address,address,uint24,int24,address)';
const QUOTE = `function quoteExactInputSingle((${POOL_KEY},bool,uint128,bytes)) returns (uint256,uint256)`;
const abi = new Interface([QUOTE]);
const ZERO_HOOK_DATA = '0x';
const chainId = 46630n;

const must = (condition, message) => { if (!condition) throw new Error(message); };

export function quotePriceScaled({ direction, amountIn, amountOut, baseDecimals, quoteDecimals }) {
  must(amountIn > 0n && amountOut > 0n, 'The quote must contain positive amounts');
  const scale = 10n ** BigInt(baseDecimals - quoteDecimals + PRICE_DECIMALS);
  return direction === 'SELL_TSLA'
    ? amountOut * scale / amountIn
    : amountIn * scale / amountOut;
}

export async function readRobinhoodQuote({ size = '0.001', direction = 'SELL_TSLA', slippageBps = 50,
  rpc = robinhoodTestnetRpc, now = Date.now() } = {}) {
  must(['SELL_TSLA', 'BUY_TSLA'].includes(direction), 'Unsupported quote direction');
  must(Number.isSafeInteger(slippageBps) && slippageBps >= 0 && slippageBps < 10_000, 'Invalid slippage');
  const [chain, block] = await Promise.all([
    rpc('eth_chainId', []),
    rpc('eth_getBlockByNumber', ['latest', false]),
  ]);
  must(BigInt(chain) === chainId, 'Robinhood Chain testnet (46630) is required');
  must(block?.number && block.hash && block.timestamp, 'Robinhood testnet did not return a complete head block');
  const zeroForOne = direction === 'BUY_TSLA';
  const inputDecimals = zeroForOne ? 6 : 18;
  const outputDecimals = zeroForOne ? 18 : 6;
  const amountIn = parseUnits(size, inputDecimals);
  const data = abi.encodeFunctionData('quoteExactInputSingle', [[
    robinhoodPool.key, zeroForOne, amountIn, ZERO_HOOK_DATA,
  ]]);
  const raw = await rpc('eth_call', [{ to: QUOTER, data }, toQuantity(BigInt(block.number))]);
  const [amountOut, gasEstimate] = abi.decodeFunctionResult('quoteExactInputSingle', raw);
  must(amountOut > 0n, 'The pool returned no output for this size');
  const price = quotePriceScaled({ direction, amountIn, amountOut, baseDecimals: 18, quoteDecimals: 6 });
  const minimumOut = amountOut * BigInt(10_000 - slippageBps) / 10_000n;
  const timestamp = BigInt(block.timestamp);
  return {
    status: 'live',
    source: 'uniswap-v4-quote',
    network: { name: 'Robinhood Chain testnet', chainId: '46630' },
    venue: 'Uniswap v4',
    pair: 'TSLA/USDG',
    quoter: QUOTER,
    poolManager: robinhoodPool.poolManager,
    poolId: robinhoodPool.id,
    poolKey: robinhoodPool.key,
    feeTier: robinhoodPool.key[2],
    tickSpacing: robinhoodPool.key[3],
    direction,
    size: { input: `${size} TSLA`, amountIn: amountIn.toString(), decimals: inputDecimals },
    output: { token: 'USDG', amountOut: amountOut.toString(), decimals: outputDecimals,
      formatted: formatDecimal(amountOut, outputDecimals) },
    minimumOut: { raw: minimumOut.toString(), formatted: formatDecimal(minimumOut, outputDecimals), slippageBps },
    price: formatDecimal(price, PRICE_DECIMALS),
    priceBaseUnits: price.toString(),
    gasEstimate: gasEstimate.toString(),
    block: { number: BigInt(block.number).toString(), hash: block.hash,
      timestamp: new Date(Number(timestamp) * 1000).toISOString(), timestampSeconds: timestamp.toString() },
    observedAt: Number(timestamp),
    fetchedAt: new Date(now).toISOString(),
    ageSeconds: Math.max(0, Math.floor(now / 1000 - Number(timestamp))),
    mark: {
      source: 'uniswap-v4-quote',
      snapshot: `${block.hash}:${direction}:${size}`,
      decimals: PRICE_DECIMALS,
      observedAt: Number(timestamp),
      priceBaseUnits: price.toString(),
    },
  };
}

export function quoteFromFixture({ fixture, size = '0.001', direction = 'SELL_TSLA' }) {
  const amountIn = parseDecimal(size, direction === 'SELL_TSLA' ? 18 : 6, 'size');
  const output = BigInt(fixture.amountOut);
  const price = quotePriceScaled({ direction, amountIn, amountOut: output, baseDecimals: 18, quoteDecimals: 6 });
  return { ...fixture, direction, size: `${size} TSLA`, amountIn: amountIn.toString(), amountOut: output.toString(),
    price: formatDecimal(price, PRICE_DECIMALS), priceBaseUnits: price.toString(),
    mark: { ...fixture.mark, priceBaseUnits: price.toString() } };
}
