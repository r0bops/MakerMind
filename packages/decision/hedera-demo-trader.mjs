import { Interface, toQuantity } from 'ethers';
import market from './fixtures/hedera-depeg-market-run.json' with { type: 'json' };
import { ROUTER, call, hexAddress, rpc } from './testnet-market-replay.mjs';
import { formatRaw } from './uniswap-math.mjs';

const size = 500_000n;
const tokenIn = hexAddress(market.base);
const tokenOut = hexAddress(market.quote);
const router = hexAddress(ROUTER);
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
    call(tokenIn, tokenAbi, 'balanceOf', [market.wallet], {}, head.number),
    call(tokenIn, tokenAbi, 'allowance', [market.wallet, router], {}, head.number),
  ]);
  const base = {
    account: market.operator, wallet: market.wallet, pool: market.poolId, amount: formatRaw(size, 6),
    pair: 'mmrUSDC / mmrUSD', quoteBlock: head.number, quoteObservedAt: Number(head.timestamp),
  };
  if (balance < size) return { ...base, status: 'needs-tokens', balance: formatRaw(balance, 6) };
  if (allowance !== size) return {
    ...base, status: 'ready',
    action: { kind: 'allowance', label: 'Approve 0.5 mmrUSDC', to: tokenIn, gas: toQuantity(1_200_000),
      data: tokenAbi.encodeFunctionData('approve', [router, size]) },
  };
  const deadline = BigInt(head.timestamp) / 60n * 60n + 120n;
  const terms = [tokenIn, tokenOut, market.fee, market.wallet, deadline, size, 0n, 0n];
  const [quote] = await call(router, routerAbi, 'exactInputSingle', [terms], { from: market.wallet }, head.number);
  terms[6] = quote * 98n / 100n;
  if (terms[6] <= 0n) throw new Error('The pool cannot fill the demo swap.');
  return {
    ...base, status: 'ready', quote: formatRaw(quote, 6), minimum: formatRaw(terms[6], 6),
    quoteRay: quote.toString(), minimumRay: terms[6].toString(), deadline: Number(deadline),
    action: { kind: 'swap', label: 'Swap 0.5 mmrUSDC', to: router, gas: toQuantity(2_600_000),
      data: routerAbi.encodeFunctionData('exactInputSingle', [terms]) },
  };
}
