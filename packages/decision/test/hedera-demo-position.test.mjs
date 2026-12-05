import assert from 'node:assert/strict';
import test from 'node:test';
import { Interface } from 'ethers';
import { readDemoPositionsAt } from '../hedera-demo-position.mjs';
import { hexAddress } from '../testnet-market-replay.mjs';
import { sqrtRatioAtTick } from '../uniswap-math.mjs';

const vaultId = '0.0.11721194';
const collection = '0.0.1310436';
const vault = hexAddress(vaultId);
const nft = { account_id: vaultId, token_id: collection, serial_number: 512, deleted: false, created_timestamp: '1796345243.099728425' };
const head = { number: '0x29f0000', timestamp: '0x6b114000' };
const liquidity = 400_000_000n;
const txHash = `0x${'42'.repeat(32)}`;
const mint = new Interface(['event PositionMinted(uint256 indexed serial,uint256 indexed nonce,uint128 liquidity,uint256 amount0,uint256 amount1)']);
const log = {
  ...mint.encodeEventLog('PositionMinted', [nft.serial_number, 5, liquidity, 4_000_000, 4_000_000]),
  address: vault, contract_id: vaultId, transaction_hash: txHash, index: 3,
};

function chains({ nfts = [nft], count = 1n, holder = vault, depth = liquidity } = {}) {
  const query = async (path) => {
    if (path.startsWith(`accounts/${vaultId}/nfts?`)) return { nfts, links: { next: null } };
    if (path.startsWith(`contracts/${vaultId}/results/logs?`)) return { logs: [log] };
    if (path === `contracts/results/${txHash}`) return { result: 'SUCCESS', contract_id: vaultId, hash: txHash, logs: [log] };
    throw new Error('Unexpected Mirror Node read');
  };
  const readCall = async (_address, _abi, method, _args, _extra, block) => {
    assert.equal(block, head.number);
    if (method === 'balanceOf') return [count];
    if (method === 'ownerOf') return [holder];
    if (method === 'positions') return [hexAddress('0.0.11721057'), hexAddress('0.0.11721058'), 3000n, -420n, 420n, depth];
    if (method === 'slot0') return [sqrtRatioAtTick(-30), -30n];
    throw new Error('Unexpected RPC read');
  };
  return { query, readCall };
}

test('a new vault position uses one Hedera block and links its verified mint', async () => {
  const snapshot = await readDemoPositionsAt(head, chains());
  assert.equal(snapshot.status, 'live');
  assert.equal(snapshot.asOf.block, BigInt(head.number).toString());
  assert.equal(snapshot.positions[0].serial, '512');
  assert.equal(snapshot.positions[0].transaction, txHash);
  assert.equal(snapshot.positions[0].inRange, true);
  assert.ok(snapshot.positions[0].amounts.every((amount) => Number(amount) > 0));
});

test('an NFT count or owner mismatch waits for indexing rather than reporting an empty vault', async () => {
  const lagging = await readDemoPositionsAt(head, chains({ nfts: [] }));
  const transferred = await readDemoPositionsAt(head, chains({ holder: hexAddress('0.0.2') }));
  for (const snapshot of [lagging, transferred]) {
    assert.equal(snapshot.status, 'indexing');
    assert.deepEqual(snapshot.positions, []);
  }
});

test('an exited, zero-liquidity NFT leaves the demo vault ready for a new mint', async () => {
  const snapshot = await readDemoPositionsAt(head, chains({ depth: 0n }));
  assert.equal(snapshot.status, 'empty');
  assert.deepEqual(snapshot.positions, []);
});
