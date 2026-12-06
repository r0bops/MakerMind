import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Interface } from 'ethers';
import { readPoolSwaps } from '../saucerswap-pool-swaps.mjs';

const iface = new Interface(['event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)']);
const pool = '0x' + '1'.repeat(40), router = '0x' + '2'.repeat(40), other = '0x' + '3'.repeat(40);
const event = (sender, index) => ({ ...iface.encodeEventLog('Swap', [sender, other, 100, -99, 1, 1, 0]),
  address: pool, logIndex: index, blockHash: '0x' + '4'.repeat(64), transactionHash: '0x' + '5'.repeat(64), blockNumber: '0xc8' });

test('attributes direct router calls to one registered pool in the stated block window', async () => {
  const rows = [event(router, '0x1'), event(other, '0x2')];
  const rpc = async (method, [filter]) => {
    assert.equal(method, 'eth_getLogs');
    assert.deepEqual(filter, { address: pool, topics: [iface.getEvent('Swap').topicHash], fromBlock: '0x65', toBlock: '0xc8' });
    return rows;
  };
  const report = await readPoolSwaps(rpc, pool, router, 200);
  assert.equal(report.swaps, 2);
  assert.equal(report.directRouterSwaps, 1);
  assert.equal(report.events[1].directRouter, false);
  assert.equal(report.events[1].amount1, '-99');
  for (const change of [{ removed: true }, { address: other }, { blockNumber: '0x64' }, { transactionHash: null }]) {
    await assert.rejects(readPoolSwaps(async () => [{ ...rows[0], ...change }], pool, router, 200), /Unexpected/);
  }
  await assert.rejects(readPoolSwaps(async () => [rows[0], rows[0]], pool, router, 200), /Duplicate/);
  assert.deepEqual((await readPoolSwaps(async () => [], pool, router, 1)).events, []);
});
