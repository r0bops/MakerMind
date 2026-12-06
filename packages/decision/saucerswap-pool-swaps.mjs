import { Interface, getAddress, isHexString } from 'ethers';

const swaps = new Interface(['event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)']);

// Report only calls witnessed in this block window. A router or aggregator can be
// upstream of the immediate sender recorded by the pool.
export async function readPoolSwaps(rpc, pool, router, endHeight) {
  const to = BigInt(endHeight);
  const from = to < 99n ? 0n : to - 99n;
  const topic = swaps.getEvent('Swap').topicHash;
  const logs = await rpc('eth_getLogs', [{ address: pool, topics: [topic],
    fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16) }]);
  const seen = new Set();
  const events = logs.map(log => {
    const block = BigInt(log.blockNumber);
    if (log.removed || getAddress(log.address) !== getAddress(pool) || log.topics?.[0] !== topic ||
        block < from || block > to || !isHexString(log.transactionHash, 32) || !isHexString(log.blockHash, 32) ||
        !/^0x[0-9a-f]+$/i.test(log.logIndex)) throw new Error('Unexpected pool swap log');
    const index = BigInt(log.logIndex).toString();
    const identity = log.blockHash + ':' + index;
    if (seen.has(identity)) throw new Error('Duplicate pool swap log');
    seen.add(identity);
    const args = swaps.decodeEventLog('Swap', log.data, log.topics);
    return { block: block.toString(), blockHash: log.blockHash, txHash: log.transactionHash, index,
      sender: args.sender, directRouter: args.sender === getAddress(router), amount0: String(args.amount0), amount1: String(args.amount1) };
  });
  return { fromBlock: from.toString(), toBlock: to.toString(), router, swaps: events.length,
    directRouterSwaps: events.filter(event => event.directRouter).length, events };
}
