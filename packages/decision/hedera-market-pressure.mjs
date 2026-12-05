import { Interface, toQuantity } from 'ethers';
import { hederaAddress, readCustody, VERIFIED_MARKET as market } from './hedera-market.mjs';
import { formatPrice, priceForSqrt, sqrtPriceFor } from './pool-price.mjs';
import { call, rpc } from './testnet-market-replay.mjs';
import { formatRaw, positionAmountsAt } from './uniswap-math.mjs';

const poolAbi = new Interface(['function slot0() view returns(uint160,int24,uint16,uint16,uint16,uint8,bool)']);
const tokenAbi = new Interface(['function allowance(address,address) view returns(uint256)', 'function balanceOf(address) view returns(uint256)']);
const factoryAbi = new Interface(['function getPool(address,address,uint24) view returns(address)']);
const swapTerms = '(address,address,uint24,address,uint256,uint256,uint256,uint160)';
const routerAbi = new Interface(['exactInputSingle', 'exactOutputSingle'].map(name => `function ${name}(${swapTerms}) payable returns(uint256)`));
const maxInput = 40_000_000n; // 40 mmrUSD, the replay budget for a single market move.

export async function simulateMarketPressure(bps, baselineBlock = null, buildTrade = false) {
  if (!Number.isInteger(bps) || (bps !== 0 && bps < 5) || bps > 500) throw new RangeError('Choose a price move between 0.05% and 5%.');
  const [chain, head] = await Promise.all([rpc('eth_chainId', []), rpc('eth_getBlockByNumber', [baselineBlock === null ? 'latest' : toQuantity(BigInt(baselineBlock)), false])]);
  if (chain !== '0x128' || !head?.number || !head.timestamp) throw new Error('Hedera testnet block unavailable.');
  const block = head.number;
  if (baselineBlock !== null && BigInt(block) !== BigInt(baselineBlock)) throw new Error('Pinned block unavailable.');
  const input = hederaAddress(market.quote.id), output = hederaAddress(market.base.id);
  const { fee, routerAddress, poolAddress, factoryAddress } = market.venue;
  const { wallet } = market.trader;
  const [[sqrtBefore], [pool], position] = await Promise.all([
    call(poolAddress, poolAbi, 'slot0', [], {}, block),
    call(factoryAddress, factoryAbi, 'getPool', [input, output, fee], {}, block),
    readCustody({ serial: '530', readCall: call, block }),
  ]);
  if (pool.toLowerCase() !== poolAddress.toLowerCase()) throw new Error('The router pair does not match the demo pool.');
  function inventory(sqrt) {
    const amounts = positionAmountsAt(position.liquidity, sqrt, position.lower, position.upper);
    return {
      inRange: sqrt >= amounts.sqrtLower && sqrt < amounts.sqrtUpper,
      base: formatRaw(amounts.amount0, market.base.decimals), quote: formatRaw(amounts.amount1, market.quote.decimals),
    };
  }
  const before = priceForSqrt(sqrtBefore, market.baseIsToken0);
  const baseline = {
    block: String(BigInt(block)), observedAt: new Date(Number(head.timestamp) * 1000).toISOString(),
    pool: market.venue.pool, before: formatPrice(before), position: position.serial, inventoryBefore: inventory(sqrtBefore),
  };
  if (bps === 0) return baseline;
  const [[allowance], [balance]] = await Promise.all([
    call(input, tokenAbi, 'allowance', [wallet, routerAddress], {}, block),
    call(input, tokenAbi, 'balanceOf', [wallet], {}, block),
  ]);
  const cap = [balance, allowance, maxInput].reduce((a, b) => a < b ? a : b);
  if (!cap) throw new Error('The demo account has no approved mmrUSD available for a router simulation.');
  const limit = sqrtPriceFor(before * BigInt(10_000 + bps) / 10_000n, market.baseIsToken0);
  const quote = async (method, amount, bound, sqrtLimit) => {
    const terms = [input, output, fee, wallet, Number(head.timestamp) + 120, amount, bound, sqrtLimit];
    const [result] = await call(routerAddress, routerAbi, method, [terms], { from: wallet }, block);
    return result;
  };
  // Less output with the price limit proves that the simulated swap stopped at that limit.
  // Both calls start from the same block. Neither changes pool or allowance state.
  const [limited, unrestricted] = await Promise.all([quote('exactInputSingle', cap, 0n, limit), quote('exactInputSingle', cap, 0n, 0n)]);
  if (limited <= 0n || limited > unrestricted) throw new Error('The router returned an unusable quote.');
  const reached = limited < unrestricted;
  const cost = await quote('exactOutputSingle', limited, cap, 0n);

  const deadline = Number(head.timestamp) + 90;
  const minOutput = limited * 995n / 1000n;
  if (buildTrade && (!reached || minOutput === 0n || deadline <= Math.floor(Date.now() / 1000))) {
    throw Object.assign(new Error('Request a fresh reachable quote before submitting.'), { status: 409 });
  }
  const terms = [input, output, fee, wallet, deadline, cost, minOutput, limit];
  if (buildTrade) await call(routerAddress, routerAbi, 'exactInputSingle', [terms], { from: wallet }, 'latest');
  return {
    ...(buildTrade ? { deadline, calldata: routerAbi.encodeFunctionData('exactInputSingle', [terms]) } : {}),
    ...baseline, bps, target: formatPrice(priceForSqrt(limit, market.baseIsToken0)),
    reached, cap: formatRaw(cap, market.quote.decimals), quotedInput: formatRaw(cost, market.quote.decimals),
    output: formatRaw(limited, market.base.decimals),
    inventoryAfter: reached ? inventory(limit) : null,
  };
}
