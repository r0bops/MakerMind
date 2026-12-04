import { Interface } from 'ethers';

export const V2_HEDGE_ROUTER = '0.0.1414040';
export const HEDGE_ABI = [
  'function withdrawInventory(uint256 amount0,uint256 amount1)',
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns(uint256)',
  'event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)',
];
const abi = new Interface(HEDGE_ABI);
export const hederaAddress = (id) => '0x' + BigInt(id.split('.')[2]).toString(16).padStart(40, '0');
const same = (a, b) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();

export function hedgeSwapInput(market, vault, amount, minimum, deadline, buy = false) {
  const [base, quote] = [market.base, market.quote].map(hederaAddress);
  return [buy ? quote : base, buy ? base : quote, 3000, hederaAddress(vault), deadline, amount, minimum, 0];
}

export function verifyHedgeReceipts({ plan, receipts, withdrawal, swap, market, vault }) {
  const { input, minOutput } = plan.decision.selected;
  const vaultAddress = hederaAddress(vault);
  const ownerAddresses = [plan.ownerWallet, hederaAddress(plan.owner)];
  if (![withdrawal, swap].every(({ result, from }) => result === 'SUCCESS' && ownerAddresses.some((owner) => same(from, owner))) ||
      !same(withdrawal.to, vaultAddress) || !same(swap.to, hederaAddress(V2_HEDGE_ROUTER)) ||
      withdrawal.function_parameters !== abi.encodeFunctionData('withdrawInventory', [input, 0]) ||
      swap.function_parameters !== abi.encodeFunctionData('exactInputSingle', [hedgeSwapInput(market, vault, input, minOutput, receipts.deadline)])) {
    throw new Error('Receipts differ from the owner-approved hedge');
  }
  const events = swap.logs.flatMap((log) => {
    if (!same(log.address, market.pool)) return [];
    const event = abi.parseLog(log);
    return event?.name === 'Swap' ? [event.args] : [];
  });
  if (events.length !== 1) throw new Error('Expected one pool swap event');
  const { recipient, amount0: paid, amount1 } = events[0];
  const output = -amount1;
  if (!same(recipient, vaultAddress) || paid !== BigInt(input) || output < BigInt(minOutput)) {
    throw new Error('Swap did not spend the exact input and settle to the vault');
  }
  return { paid, output };
}

export function hedgeValueBps(portfolio, reference) {
  const price = BigInt(reference.priceBaseUnits);
  const baseValue = BigInt(portfolio[0]) * price;
  const total = baseValue + BigInt(portfolio[1]) * 10n ** BigInt(reference.decimals);
  if (baseValue < 0n || total <= 0n) throw new Error('Invalid marked hedge balances');
  return { numerator: baseValue * 10000n, total, bps: baseValue * 10000n / total };
}
