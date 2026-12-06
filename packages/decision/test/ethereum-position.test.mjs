import assert from 'node:assert/strict';
import test from 'node:test';
import { Interface, ZeroAddress } from 'ethers';
import { readEthereumPosition } from '../ethereum-position.mjs';

const owner = '0x' + '1'.repeat(40), manager = '0xc36442b4a4522e871399cd717abdd847ab11fe88';
const usdc = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', weth = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const factory = '0x1f98431c8ad98523631ae4a59f267346ea31f984', pool = '0x' + '2'.repeat(40);
const abi = new Interface(['function ownerOf(uint256) returns(address)',
  'function positions(uint256) returns(uint96,address,address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)',
  'function factory() returns(address)', 'function getPool(address,address,uint24) returns(address)',
  'function slot0() returns(uint160,int24,uint16,uint16,uint16,uint8,bool)', 'function liquidity() returns(uint128)']);

function read({ token0 = usdc, poolAddress = pool, liquidity = 10000n, reorg, chain = '0x1', ...options } = {}) {
  let blocks = 0;
  const rpc = async (method, params) => {
    if (method === 'eth_chainId') return chain;
    if (method === 'eth_getBlockByNumber') return { number: '0xa', timestamp: '0x64',
      hash: '0x' + (++blocks > 1 && reorg ? 'b' : 'a').repeat(64) };
    assert.equal(method, 'eth_call');
    const [{ to, data }, tag] = params;
    assert.equal(tag, '0xa');
    const call = abi.parseTransaction({ data });
    const fields = { ownerOf: [owner], factory: [factory], getPool: [poolAddress], liquidity: [123456],
      positions: [0, ZeroAddress, token0, weth, 500, -10, 10, liquidity, 0, 0, 7, 9], slot0: [1n << 96n, 0, 0, 0, 0, 0, true] };
    const contracts = { ownerOf: manager, factory: manager, positions: manager, getPool: factory, slot0: pool, liquidity: pool };
    assert.equal(to.toLowerCase(), contracts[call.name]);
    if (call.name === 'getPool') assert.deepEqual([...call.args].map(String).map(x => x.toLowerCase()), [usdc, weth, '500']);
    if (['ownerOf', 'positions'].includes(call.name)) assert.equal(call.args[0], 57n);
    return abi.encodeFunctionResult(call.name, fields[call.name]);
  };
  return readEthereumPosition({ tokenId: '57', custodian: owner, rpc, now: () => 101000, ...options });
}

test('verifies Ethereum custody and underlying principal at a pinned canonical block', async () => {
  const result = await read();
  assert.equal(result.status, 'funded');
  assert.deepEqual(result.principal, { usdcRaw: '4', wethRaw: '4' });
  assert.deepEqual(result.tokensOwed, { usdcRaw: '7', wethRaw: '9' });
  assert.equal(result.inRange, true);
  assert.equal((await read({ liquidity: 0n })).status, 'no-liquidity');
  const mismatch = await read({ custodian: '0x' + '3'.repeat(40) });
  assert.equal(mismatch.status, 'custody-mismatch');
  assert.equal(mismatch.principal, undefined);
});

test('rejects the wrong market, fork, chain, configuration and stale latest observation', async () => {
  await assert.rejects(read({ token0: weth }), /does not belong/);
  await assert.rejects(read({ poolAddress: ZeroAddress }), /Unregistered/);
  await assert.rejects(read({ reorg: true }), /block changed/);
  await assert.rejects(read({ chain: '0xaa36a7' }), /block does not match/);
  await assert.rejects(read({ now: () => 220000 }), /observation window/);
  assert.equal((await read({ now: () => 220000, blockTag: '0xa' })).asOf.number, '10');
  assert.equal((await read({ tokenId: '', custodian: '' })).status, 'not-configured');
  await assert.rejects(read({ custodian: '' }), /Configure/);
  await assert.rejects(read({ tokenId: '0' }), /Configure/);
});
