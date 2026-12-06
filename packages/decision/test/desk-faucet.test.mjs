import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Wallet } from 'ethers';
import { CAPITAL_TOKEN, authenticateFunding, faucetClaimMessage, fundDesk, fundedBalance } from '../desk-faucet.mjs';

const wallet = new Wallet('0x' + '11'.repeat(32));
const signed = async (amount, signer = wallet) => ({ address: wallet.address, amount, signature: await signer.signMessage(faucetClaimMessage(wallet.address, amount)) });

test('a funding request must be signed by the receiving wallet for the exact amount', async () => {
  const good = await signed(10_000);
  assert.deepEqual(authenticateFunding(good), { address: wallet.address, amount: 10_000 });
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
  assert.deepEqual(again, { address: wallet.address, token: CAPITAL_TOKEN.token, symbol: 'mUSD', amount: 25_000, already: true });
  await assert.rejects(fundDesk(await signed(10_000), { env: {}, request: mirror([]) }), { status: 503 });
});
