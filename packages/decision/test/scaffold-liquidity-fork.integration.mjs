// Run against an explicitly started loopback Anvil Ethereum mainnet fork.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { readPortfolio } from '../scaffold-portfolio.mjs';
import { preparePurchase } from '../scaffold-purchases.mjs';
import { prepareLiquidity } from '../scaffold-liquidity.mjs';
import { ethereumMainnetRpc as rpc } from '../ethereum-mainnet.mjs';

test('owner desk wraps, buys, approves, mints and discovers the funded NFT on the Ethereum fork', async () => {
  process.env.MAKERMIND_ETHEREUM_RPC_URL = 'http://127.0.0.1:18664';
  assert.match(await rpc('web3_clientVersion', []), /anvil/i);
  assert((await rpc('anvil_nodeInfo', [])).forkConfig);
  assert.equal(await rpc('eth_chainId', []), '0x1');
  const [owner] = await rpc('eth_accounts', []);
  const mineAt = Math.floor(Date.now() / 1000);
  const latest = await rpc('eth_getBlockByNumber', ['latest', false]);
  if (Number(BigInt(latest.timestamp)) < mineAt) {
    await rpc('evm_setNextBlockTimestamp', [mineAt], { allowPending: true });
    await rpc('evm_mine', [], { allowPending: true });
  }
  async function confirm(quote) {
    const hash = await rpc('eth_sendTransaction', [quote.transaction]);
    for (let i = 0; i < 20; i++) {
      const receipt = await rpc('eth_getTransactionReceipt', [hash], { allowPending: true });
      if (receipt) {
        assert.equal(receipt.status, '0x1');
        return;
      }
      await wait(250);
    }
    assert.fail('Missing local fork receipt');
  }
  for (const symbol of ['USDC', 'WETH']) {
    const q = await preparePurchase('ethereum', owner, symbol, '0.001', rpc);
    assert(q.deadline > Date.now() / 1000);
    await confirm(q);
  }
  const before = await readPortfolio('ethereum', owner, '', rpc);
  assert.equal(before.balances.WETH, '0.001');
  assert(Number(before.balances.USDC) > 1);
  const fields = { usdc: '0.5', weth: '0.0004' };
  for (let step = 0; step < 3; step++) {
    const q = await prepareLiquidity({}, 'ethereum', owner, fields);
    Object.assign(fields, { deadline: q.mintTerms.deadline, lower: q.mintTerms.lower, upper: q.mintTerms.upper });
    await confirm(q);
  }
  const after = await readPortfolio('ethereum', owner, '', rpc);
  assert.equal(after.positionError, null);
  assert.equal(after.positions.length, before.positions.length + 1);
  assert(after.positions.some((p) => p.status === 'In range' && Number(p.usdc) > 0 && Number(p.weth) > 0));
});
