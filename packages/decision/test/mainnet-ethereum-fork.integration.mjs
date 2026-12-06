// Run only on a disposable local Anvil fork. The test uses one of its generated accounts.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { Interface, toQuantity } from 'ethers';
import { readSetupMarket, venues, prepareEthereumMint, prepareEthereumExit } from '../mainnet-setup.mjs';
import { readEthereumPosition } from '../ethereum-position.mjs';

test('open, increase, close and account for a WETH/USDC v3 position on the local Ethereum fork', async () => {
  const port = Number(process.env.MAKERMIND_ETHEREUM_FORK_PORT ?? 18663);
  assert(Number.isInteger(port) && port >= 1 && port <= 65535);
  async function rpc(method, params = []) {
    const response = await fetch('http://127.0.0.1:' + port, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const { result, error } = await response.json();
    if (error) throw new Error(method + ': ' + error.message);
    return result;
  }
  assert.match(await rpc('web3_clientVersion'), /anvil/i);
  assert((await rpc('anvil_nodeInfo')).forkConfig);
  assert.equal(await rpc('eth_chainId'), '0x1');
  const [owner] = await rpc('eth_accounts');
  const [usdc, weth] = venues.ethereum.tokens;
  const router = '0xE592427A0AEce92De3Edee1F18E0157C05861564';
  const walletAbi = new Interface([
    'function deposit() payable',
    'function approve(address,uint256) returns(bool)',
    'function exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160)) payable returns(uint256)',
  ]);
  async function submit(tx) {
    const hash = await rpc('eth_sendTransaction', [{ ...tx, from: owner, gas: '0x773594' }]);
    let receipt;
    for (let attempt = 0; attempt < 120 && !receipt; attempt++) {
      receipt = await rpc('eth_getTransactionReceipt', [hash]);
      if (!receipt) await wait(500);
    }
    assert.equal(receipt?.status, '0x1', 'Fork transaction reverted ' + hash);
    return hash;
  }
  await rpc('evm_setNextBlockTimestamp', [Math.floor(Date.now() / 1000) + 1]);
  await rpc('evm_mine');
  const deadline = Math.floor(Date.now() / 1000) + 2400,
    swapIn = 10n ** 16n;
  await submit({ to: weth, data: walletAbi.encodeFunctionData('deposit'), value: toQuantity(2n * swapIn) });
  await submit({ to: weth, data: walletAbi.encodeFunctionData('approve', [router, swapIn]) });
  await submit({
    to: router,
    data: walletAbi.encodeFunctionData('exactInputSingle', [[weth, usdc, 500, owner, deadline, swapIn, 1, 0]]),
  });
  const current = async () => {
    const block = await rpc('eth_getBlockByNumber', ['latest', false]);
    const now = () => Number(BigInt(block.timestamp)) * 1000;
    return { now, market: await readSetupMarket(venues.ethereum, rpc, now) };
  };
  const initial = await current(),
    mid = Math.floor(initial.market.currentTick / 10) * 10;
  const config = {
    owner,
    tickLower: mid - 600,
    tickUpper: mid + 600,
    usdcMaxRaw: '2000000',
    wethMaxRaw: '1000000000000000',
    deadline,
    slippageBps: 10,
  };
  async function add(terms) {
    let { market, now } = await current();
    const draft = await prepareEthereumMint(market, terms, rpc, now);
    for (const approval of draft.approvals) await submit(approval);
    ({ market, now } = await current());
    const ready = await prepareEthereumMint(market, terms, rpc, now);
    assert.equal(ready.status, 'simulated');
    return { tokenId: ready.simulation.tokenId, hash: await submit(ready.mint) };
  }
  const mint = await add(config);
  const increased = await add({ ...config, tokenId: mint.tokenId });
  assert.equal(increased.tokenId, mint.tokenId);
  const { market, now } = await current();
  const exit = await prepareEthereumExit(
    market,
    { owner, tokenId: mint.tokenId, reductionBps: 10000, slippageBps: 10, deadline },
    rpc,
    now
  );
  await submit(exit.transaction);
  const last = await current();
  const position = await readEthereumPosition({
    custodian: owner,
    tokenId: mint.tokenId,
    mint: mint.hash,
    rpc,
    now: last.now,
  });
  assert.equal(position.status, 'no-liquidity');
  assert.equal(position.valuation.status, 'reconciled');
  assert.equal(position.valuation.transactions.length, 3);
  assert.notEqual(position.valuation.afterPositionGasRaw, null);
});
