import test from 'node:test';
import assert from 'node:assert/strict';
import { Interface } from 'ethers';
import { readPortfolio } from '../scaffold-portfolio.mjs';
import { estimateOwnerCall, preparePurchase } from '../scaffold-purchases.mjs';
import { hederaAddress } from '../hedera-market.mjs';
import { venues } from '../mainnet-setup.mjs';

const owner = '0x' + 'aa'.repeat(20);
const holder = hederaAddress('0.0.12345');
const v = venues.hedera;
const abi = new Interface([
  'function balanceOf(address) view returns(uint256)',
  'function ownerOf(uint256) view returns(address)',
  'function positions(uint256) view returns(address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)',
  'function slot0() view returns(uint160,int24,uint16,uint16,uint16,uint8,bool)',
]);
const head = { hash: '0x' + 'aa'.repeat(32), number: '0x1234', timestamp: '0x70000000' };
const serials = async () => ({ serials: ['3'], numericAddress: holder, limited: false });
const fixture =
  (custodian = holder) =>
  async (method, args) => {
    if (method === 'eth_chainId') return '0x127';
    if (method === 'eth_getBlockByNumber') return head;
    if (method === 'eth_getBalance') return '0xde0b6b3a7640000';
    const name = abi.parseTransaction(args[0]).name;
    const values = {
      balanceOf: [1000000n],
      ownerOf: [custodian],
      positions: [...v.tokens, v.fee, -600, 600, 100000000n, 0, 0, 0, 0],
      slot0: [2n ** 96n, 0, 0, 0, 0, 0, true],
    };
    return abi.encodeFunctionResult(name, values[name]);
  };

test('Hedera discovery verifies custody including a numeric HTS owner address and computes LP inventory', async () => {
  const p = await readPortfolio('hedera', owner, '', fixture(), serials);
  assert.equal(p.balances.native, '1.0');
  assert.equal(p.positions[0].serial, '3');
  assert.equal(p.positions[0].status, 'In range');
  assert(Number(p.positions[0].usdc) > 0 && Number(p.positions[0].weth) > 0);
  const mismatch = await readPortfolio('hedera', owner, '', fixture(hederaAddress('0.0.999')), serials);
  assert.equal(mismatch.positions.length, 0);
  assert.match(mismatch.positionError, /incomplete/);
});
test('Hedera reports ERC-20 wallet WETH independently of the eight-decimal pool token', async () => {
  const rpc = fixture();
  let unavailable = false;
  const read = async (method, args) => {
    if (method === 'eth_call' && args[0].to === '0xca367694cdac8f152e33683bb36cc9d6a73f1ef2') {
      assert.equal(args[1], head.number);
      if (unavailable) throw new Error('RPC unavailable');
      return abi.encodeFunctionResult('balanceOf', [142760000000000n]);
    }
    return rpc(method, args);
  };
  const portfolio = await readPortfolio('hedera', owner, '', read, serials);
  assert.equal(portfolio.balances.erc20Weth, '0.00014276');
  assert.equal(portfolio.balances.WETH, '0.01');
  unavailable = true;
  const partial = await readPortfolio('hedera', owner, '', read, serials);
  assert.equal(partial.balances.erc20Weth, null);
  assert.equal(partial.balances.USDC, '1.0');
});
test('desk rejects unsafe purchase sizes and does not prepare new transactions on the wrong network', async () => {
  await assert.rejects(preparePurchase('hedera', owner, 'WETH', '1.000000001'), /precision/);
  await assert.rejects(
    estimateOwnerCall(async () => '0x128', 295, owner, {}),
    /chain mismatch/,
  );
  const reference = async () => ({ observedAt: Math.floor(Date.now() / 1000), priceBaseUnits: '100000000' });
  await assert.rejects(preparePurchase('hedera', owner, 'USDC', '26', fixture(), reference), /\$25 pilot limit/);
});
