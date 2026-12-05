import assert from 'node:assert/strict';
import test from 'node:test';
import { Client, PrivateKey, Transaction } from '@hiero-ledger/sdk';
import { Wallet } from 'ethers';
import { authenticateClaim, makeGrant } from '../judge-funding.mjs';
import { judgeClaimMessage } from '../starter-grant.mjs';

test('any wallet can claim its own testnet starter grant with a signature', async () => {
  const wallet = Wallet.createRandom();
  const signature = await wallet.signMessage(judgeClaimMessage(wallet.address));
  const body = { address: wallet.address.toLowerCase(), signature };
  assert.equal(authenticateClaim(body), wallet.address);
  assert.throws(() => authenticateClaim({ ...body, address: Wallet.createRandom().address }), /Sign the starter grant/);
  assert.throws(() => authenticateClaim({ address: wallet.address }), /Sign the starter grant/);
});

test('the signed native grant atomically sends HBAR and both demo tokens to one wallet alias', async () => {
  const address = Wallet.createRandom().address;
  const client = Client.forTestnet().setOperator('0.0.1234', PrivateKey.generateECDSA());
  try {
    const signed = await makeGrant(client.operatorAccountId, address).freezeWith(client).signWithOperator(client);
    const tx = Transaction.fromBytes(signed.toBytes());
    const amounts = [...tx.hbarTransfers].map(([account, amount]) => [account.toString(), amount.toTinybars().toString()]);
    assert.deepEqual(amounts.sort(), [['0.0.' + address.slice(2).toLowerCase(), '2500000000'], ['0.0.1234', '-2500000000']].sort());
    for (const [token, entries] of tx.tokenTransfers) {
      assert.ok(['0.0.11721057', '0.0.11721058'].includes(token.toString()));
      assert.deepEqual([...entries].map(([k,v]) => [k.toString(), v.toString()]).sort(),
        [['0.0.' + address.slice(2).toLowerCase(), '5000000'], ['0.0.1234', '-5000000']].sort());
    }
    assert.equal(tx.tokenTransfers.size, 2);
  } finally { client.close(); }
});
