import assert from 'node:assert/strict';
import test from 'node:test';
import { Interface } from 'ethers';
import { confirmedBuy } from '../hedera-pressure-runs.mjs';
import { VERIFIED_MARKET as market } from '../hedera-market.mjs';

const abi = new Interface(['event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)']);
const swap = abi.encodeEventLog('Swap', [market.venue.routerAddress, market.trader.wallet, -1000000n, 1010000n, 2n ** 96n, 10n, 0]);
const receipt = { hash: '0x' + 'a'.repeat(64), result: 'SUCCESS', block_number: 21, timestamp: '1234.0001',
  function_parameters: '0x1234', to: market.venue.routerAddress, from: market.trader.wallet, logs: [{ ...swap, address: market.venue.poolAddress }] };
const quote = { quotedInput: '1.1', target: '1.03', before: '0.99', block: '20', calldata: '0x1234' };
test('confirmed buy binds the event and reads the pool at its receipt block', async () => {
  const result = await confirmedBuy(receipt, quote, async (bps, block) => {
    assert.equal(bps, 0); assert.equal(block, 21);
    return { before: '1.0001', block: '21', inventoryBefore: { base: '4', quote: '6' } };
  });
  assert.equal(result.executionPrice, '1.00000000');
  assert.equal(result.price, '1.0001');
  assert.equal(result.target, '1.03');
  assert.equal(result.amountIn, '1.01');
});
test('rejects a failed, unrelated, oversized or wrong-pool receipt', async () => {
  for (const change of [{ result: 'CONTRACT_REVERT_EXECUTED' }, { from: market.vault.ownerAddress },
    { function_parameters: '0xabcd' }, { block_number: 19 }, { logs: [] }]) {
    await assert.rejects(confirmedBuy({ ...receipt, ...change }, quote));
  }
  await assert.rejects(confirmedBuy(receipt, { ...quote, quotedInput: '1' }));
});
