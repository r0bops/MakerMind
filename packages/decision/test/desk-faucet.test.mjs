import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Wallet } from 'ethers';
import { CAPITAL_TOKEN, authenticateFunding, faucetClaimMessage, fundDesk, fundedBalance } from '../desk-faucet.mjs';

const wallet = new Wallet('0x' + '11'.repeat(32));
const signed = async (amount, signer = wallet) => ({ address: wallet.address, amount, signature: await signer.signMessage(faucetClaimMessage(wallet.address, amount)) });

test('a funding request must be signed by the receiving wallet for the exact amount', async () => {
  const good = await signed(10_000);
  assert.deepEqual(authenticateFunding(good), { address: wallet.address, amount: 10_000, assetValue: 0, sepoliaValue: 0, robinhoodValue: 0 });
  const split = { address: wallet.address, amount: 10_000, assetValue: 2_250, signature: await wallet.signMessage(faucetClaimMessage(wallet.address, 10_000, 2_250)) };
  assert.equal(authenticateFunding(split).assetValue, 2_250);
  assert.throws(() => authenticateFunding({ ...split, assetValue: 2_000 }), { status: 403 });
  assert.throws(() => authenticateFunding({ ...split, assetValue: 6_000 }), { status: 400 });
  assert.throws(() => authenticateFunding({ ...good, signature: '0x00' }), { status: 403 });
  assert.throws(() => authenticateFunding({ ...good, amount: 20_000 }), { status: 403 });
  const forged = await signed(10_000, new Wallet('0x' + '22'.repeat(32)));
  assert.throws(() => authenticateFunding(forged), { status: 403 });
  for (const amount of [999, 1_000_001, 1.5, 'lots']) assert.throws(() => authenticateFunding({ address: wallet.address, amount, signature: '0x' }), { status: 400 });
});

test('a wallet that already holds test dollars is not funded twice, and a missing faucet is reported', async () => {
  const mirror = (tokens, status = 200) => async () => ({ status, ok: status === 200, json: async () => ({ tokens }) });
  assert.equal(await fundedBalance(wallet.address, mirror([], 404)), null);
  assert.equal(await fundedBalance(wallet.address, mirror([])), 0);
  assert.equal(await fundedBalance(wallet.address, mirror([{ token_id: CAPITAL_TOKEN.token, balance: 25_000_000_000 }])), 25_000);
  const env = { MAKERMIND_FAUCET_ID: '0.0.1', MAKERMIND_FAUCET_KEY: '11'.repeat(32) };
  const again = await fundDesk(await signed(10_000), { env, request: mirror([{ token_id: CAPITAL_TOKEN.token, balance: 25_000_000_000 }]) });
  assert.deepEqual(again, { address: wallet.address, token: CAPITAL_TOKEN.token, symbol: 'mUSD', amount: 25_000, already: true, sepolia: null, robinhood: null });
  await assert.rejects(fundDesk(await signed(10_000), { env: {}, request: mirror([]) }), { status: 503 });
});

test('the pool price is read as dollars per asset token', async () => {
  const { poolPrice } = await import('../desk-capital.mjs');
  const sqrt = BigInt(Math.round(Math.sqrt(1 / 134.9) * 2 ** 48)) * 2n ** 48n;
  assert.ok(Math.abs(poolPrice(sqrt) - 134.9) < 1e-6);
});

test('the Sepolia share is signed for and bounded', async () => {
  const body = { address: wallet.address, amount: 10_000, assetValue: 2_250, sepoliaValue: 2_000,
    signature: await wallet.signMessage(faucetClaimMessage(wallet.address, 10_000, 2_250, 2_000)) };
  assert.deepEqual(authenticateFunding(body), { address: wallet.address, amount: 10_000, assetValue: 2_250, sepoliaValue: 2_000, robinhoodValue: 0 });
  assert.throws(() => authenticateFunding({ ...body, sepoliaValue: 1_000 }), { status: 403 });
  assert.throws(() => authenticateFunding({ ...body, sepoliaValue: 6_000 }), { status: 400 });
  assert.throws(() => authenticateFunding({ ...body, assetValue: 4_500 }), { status: 400 });
});

test('the Robinhood Chain share is signed for, and its v4 mint is built for the owner', async () => {
  const body = { address: wallet.address, amount: 10_000, assetValue: 2_250, sepoliaValue: 2_000, robinhoodValue: 3_500,
    signature: await wallet.signMessage(faucetClaimMessage(wallet.address, 10_000, 2_250, 2_000, 3_500)) };
  assert.equal(authenticateFunding(body).robinhoodValue, 3_500);
  assert.throws(() => authenticateFunding({ ...body, robinhoodValue: 3_000 }), { status: 403 });
  assert.throws(() => authenticateFunding({ ...body, assetValue: 2_500 }), { status: 400 });
  const { robinhoodMint } = await import('../desk-robinhood.mjs');
  const plan = robinhoodMint({ owner: wallet.address, usd: 1_750_000_000n, asset: 12_972_299n, now: 1_800_000_000 });
  assert.equal(plan.approvals.length, 4);
  assert.deepEqual([plan.tickLower, plan.tickUpper], [48720, 49320]);
  assert.equal(plan.mint.to, CAPITAL_TOKEN.robinhood.positionManager);
  assert.ok(BigInt(plan.liquidity) > 0n && plan.mint.data.includes(wallet.address.slice(2).toLowerCase()));
  assert.throws(() => robinhoodMint({ owner: wallet.address, usd: 0n, asset: 1n }), { status: 400 });
});
