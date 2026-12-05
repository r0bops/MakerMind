import { Interface, toQuantity } from 'ethers';
import { hederaAddress, VERIFIED_MARKET } from './hedera-market.mjs';
import { call, rpc } from './testnet-market-replay.mjs';
import { formatRaw } from './uniswap-math.mjs';

const market = VERIFIED_MARKET;
const size = BigInt(market.quoteSizeBaseUnits);
const tokenIn = hederaAddress(market.base.id);
const tokenOut = hederaAddress(market.quote.id);
const router = market.venue.routerAddress;
const tokenAbi = new Interface([
  'function balanceOf(address owner) view returns(uint256)',
  'function allowance(address owner,address spender) view returns(uint256)',
  'function approve(address spender,uint256 amount) returns(bool)',
]);
const routerAbi = new Interface([
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)',
]);

export async function prepareDemoSwap() {
  const [chain, head] = await Promise.all([rpc('eth_chainId', []), rpc('eth_getBlockByNumber', ['latest', false])]);
  if (chain !== '0x128' || !head?.timestamp || !head?.number) throw new Error('The Hedera testnet quote is unavailable.');
  const [[balance], [allowance]] = await Promise.all([
    call(tokenIn, tokenAbi, 'balanceOf', [market.trader.wallet], {}, head.number),
    call(tokenIn, tokenAbi, 'allowance', [market.trader.wallet, router], {}, head.number),
  ]);
  const base = {
    account: market.trader.account, wallet: market.trader.wallet, pool: market.venue.pool,
    amount: formatRaw(size, market.base.decimals), pair: `${market.base.symbol} / ${market.quote.symbol}`,
    quoteBlock: head.number, quoteObservedAt: Number(head.timestamp),
  };
  if (balance < size) return { ...base, status: 'needs-tokens', balance: formatRaw(balance, market.base.decimals) };
  if (allowance !== size) return {
    ...base, status: 'ready',
    action: { kind: 'allowance', label: `Approve ${formatRaw(size, market.base.decimals)} ${market.base.symbol}`,
      to: tokenIn, gas: toQuantity(1_200_000),
      data: tokenAbi.encodeFunctionData('approve', [router, size]) },
  };
  const deadline = BigInt(head.timestamp) / 60n * 60n + 120n;
  const terms = [tokenIn, tokenOut, market.venue.fee, market.trader.wallet, deadline, size, 0n, 0n];
  const [quote] = await call(router, routerAbi, 'exactInputSingle', [terms], { from: market.trader.wallet }, head.number);
  terms[6] = quote * 98n / 100n;
  if (terms[6] <= 0n) throw new Error('The pool cannot fill the demo swap.');
  return {
    ...base, status: 'ready', quote: formatRaw(quote, market.quote.decimals),
    minimum: formatRaw(terms[6], market.quote.decimals),
    quoteRay: quote.toString(), minimumRay: terms[6].toString(), deadline: Number(deadline),
    action: { kind: 'swap', label: `Swap ${formatRaw(size, market.base.decimals)} ${market.base.symbol}`,
      to: router, gas: toQuantity(2_600_000),
      data: routerAbi.encodeFunctionData('exactInputSingle', [terms]) },
  };
}
