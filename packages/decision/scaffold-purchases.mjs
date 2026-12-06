// Owner-initiated, exact-input acquisition for the two configured mainnet pilot assets.
import assert from 'node:assert/strict';
import { Interface, formatUnits, getAddress, parseUnits, solidityPacked, toQuantity } from 'ethers';
import { venues } from './mainnet-setup.mjs';
import { hederaAddress } from './hedera-market.mjs';
import { readKrakenTrade } from './kraken-trade.mjs';
import { rehearsalPolicy } from './mainnet-rehearsal-policy.mjs';
import { networksRpc } from './scaffold-portfolio.mjs';

const abi = new Interface([
  'function deposit() payable',
  'function associate() returns(int64)',
  'function isAssociated() view returns(bool)',
  'function factory() view returns(address)',
  'function getPool(address,address,uint24) view returns(address)',
  'function quoteExactInput(bytes,uint256) returns(uint256,uint160[],uint32[],uint256)',
  'function exactInput((bytes path,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum)) payable returns(uint256)',
  'function refundETH() payable',
  'function multicall(bytes[]) payable returns(bytes[])',
]);
const contracts = {
  hedera: {
    router: hederaAddress('0.0.3949434'),
    native: hederaAddress('0.0.1456986'),
  },
  ethereum: {
    router: '0xE592427A0AEce92De3Edee1F18E0157C05861564',
    quoter: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e',
    native: venues.ethereum.tokens[1],
  },
};

export async function price(pair) {
  const trade = await readKrakenTrade(pair);
  const age = Date.now() / 1000 - trade.observedAt;
  assert(age >= -5 && age <= rehearsalPolicy.maxAgeSeconds, 'Price reference expired. Request a fresh preview.');
  return trade;
}

export async function estimateOwnerCall(rpc, chain, owner, request) {
  assert(BigInt(await rpc('eth_chainId', [])) === BigInt(chain), 'Wallet chain mismatch.');
  const tx = { from: owner, to: request.to, value: request.value, data: request.data };
  const [gas, gasPrice, funds, nonce, confirmed] = await Promise.all([
    rpc('eth_estimateGas', [tx]),
    rpc('eth_gasPrice', []),
    rpc('eth_getBalance', [owner, 'pending']),
    rpc('eth_getTransactionCount', [owner, 'pending']),
    rpc('eth_getTransactionCount', [owner, 'latest']),
  ]);
  assert(BigInt(nonce) === BigInt(confirmed), 'An owner transaction is pending. Check your wallet activity.');
  const maxGas = (BigInt(gas) * 110n + 99n) / 100n;
  const fee = maxGas * BigInt(gasPrice);
  assert(
    BigInt(funds) >= BigInt(tx.value) + fee,
    'Insufficient native balance for the action and estimated network fee.',
  );
  return {
    transaction: { ...tx, chainId: toQuantity(chain), gas: toQuantity(maxGas), gasPrice, nonce, type: '0x0' },
    fee: formatUnits(fee, 18),
  };
}

export async function preparePurchase(net, owner, symbol, input, rpc = networksRpc[net], reference = price) {
  const v = venues[net],
    h = net === 'hedera';
  assert(v && ['USDC', 'WETH'].includes(symbol), 'Select WETH or USDC on a configured venue.');
  const decimals = h ? 8 : 18,
    outIndex = symbol === 'USDC' ? 0 : 1;
  assert(
    typeof input === 'string' &&
      /^\d{1,9}(\.\d{1,18})?$/.test(input) &&
      (input.split('.')[1]?.length ?? 0) <= decimals,
    'Enter a positive native token amount at network precision.',
  );
  const amount = parseUnits(input, decimals);
  assert(amount > 0n, 'Enter an amount above zero.');
  const [head, network, nativePrice] = await Promise.all([
    rpc('eth_getBlockByNumber', ['latest', false]),
    rpc('eth_chainId', []),
    reference(h ? 'HBARUSD' : 'XETHZUSD'),
  ]);
  assert(BigInt(network) === BigInt(v.chainId), 'Unexpected purchase network.');
  const now = Math.floor(Date.now() / 1000);
  const deadline = Math.min(now + 120, Number(BigInt(head.timestamp)) + 120, nativePrice.observedAt + 120);
  assert(deadline > now, 'Quote block or reference expired.');
  const usd = amount * BigInt(nativePrice.priceBaseUnits);
  assert(
    usd <= BigInt(rehearsalPolicy.venueUsdMicros) * 100n * 10n ** BigInt(decimals),
    'Purchase exceeds the $25 pilot limit.',
  );
  const token = v.tokens[outIndex],
    route = contracts[net],
    native = h ? 'HBAR' : 'ETH';
  const value = toQuantity(parseUnits(input, 18));
  const call = async (to, method, args) =>
    abi.decodeFunctionResult(
      method,
      await rpc('eth_call', [{ from: owner, to, data: abi.encodeFunctionData(method, args) }, head.number]),
    );
  let tx, label, terms;
  if (h && !(await call(token, 'isAssociated', []))[0]) {
    tx = { to: token, data: abi.encodeFunctionData('associate'), value: '0x0' };
    const [code] = abi.decodeFunctionResult(
      'associate',
      await rpc('eth_call', [{ ...tx, from: owner }, head.number]),
    );
    assert(code === 22n, 'Hedera token association simulation failed.');
    label = 'Associate ' + symbol;
    terms = 'Enable this token for the owner. Review a new purchase quote after confirmation.';
  } else if (!h && symbol === 'WETH') {
    tx = { to: token, data: abi.encodeFunctionData('deposit'), value };
    label = 'Wrap ETH';
    terms = input + ' ETH → ' + input + ' WETH in your owner wallet';
  } else {
    for (const address of h ? [route.router] : [route.router, route.quoter])
      assert(
        getAddress((await call(address, 'factory', []))[0]) === getAddress(v.factory),
        'Unexpected swap deployment.',
      );
    const path =
      h && outIndex === 1
        ? solidityPacked(
            ['address', 'uint24', 'address', 'uint24', 'address'],
            [route.native, 1500, v.tokens[0], v.fee, token],
          )
        : solidityPacked(['address', 'uint24', 'address'], [route.native, h ? 1500 : v.fee, token]);
    // Hedera's relay supports a read-only simulation of the owner's exact payable route.
    // Only the final slippage-protected calldata below is returned for signing.
    const [out] = h
      ? abi.decodeFunctionResult(
          'exactInput',
          await rpc('eth_call', [
            {
              from: owner,
              to: route.router,
              value,
              data: abi.encodeFunctionData('exactInput', [[path, owner, deadline, amount, 0n]]),
            },
            head.number,
          ]),
        )
      : await call(route.quoter, 'quoteExactInput', [path, amount]);
    const minimum = (out * 995n) / 1000n;
    assert(minimum > 0n, 'The amount is too small for this pool.');
    const outPrice = await reference(symbol === 'USDC' ? 'USDCUSD' : 'XETHZUSD');
    const outValue = out * BigInt(outPrice.priceBaseUnits) * 10n ** BigInt(decimals);
    const inValue = usd * 10n ** BigInt(v.decimals[outIndex]);
    const age = now - outPrice.observedAt;
    assert(
      age <= 120 &&
        age >= -5 &&
        (outValue > inValue ? outValue - inValue : inValue - outValue) * 10000n <=
          inValue * BigInt(rehearsalPolicy.maxDivergenceBps),
      'Pool quote is outside the pilot price limit.',
    );
    const expiry = Math.min(deadline, outPrice.observedAt + 120);
    const swap = abi.encodeFunctionData('exactInput', [[path, owner, expiry, amount, minimum]]);
    tx = {
      to: route.router,
      value,
      data: h ? abi.encodeFunctionData('multicall', [[swap, abi.encodeFunctionData('refundETH')]]) : swap,
    };
    label = 'Buy ' + symbol;
    terms = input + ' ' + native + ' → at least ' + formatUnits(minimum, v.decimals[outIndex]) + ' ' + symbol;
    return { label, terms, deadline: expiry, ...(await estimateOwnerCall(rpc, v.chainId, owner, tx)) };
  }
  return { label, terms, deadline, ...(await estimateOwnerCall(rpc, v.chainId, owner, tx)) };
}
