import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import { Client, PrivateKey, Transaction } from '@hiero-ledger/sdk';
import { Wallet } from 'ethers';
import { authenticateClaim, makeGrant } from '../judge-funding.mjs';
import { judgeClaimMessage } from '../judge-invite.mjs';

test('a judge must own the address bound to an allowlisted invitation', async () => {
  const invite = randomBytes(32).toString('hex');
  const digest = createHash('sha256').update(invite).digest('hex');
  const wallet = Wallet.createRandom();
  const signature = await wallet.signMessage(judgeClaimMessage(digest, wallet.address));
  const body = { invite, address: wallet.address, signature };
  assert.deepEqual(authenticateClaim(body, digest), { digest, address: wallet.address });
  assert.throws(() => authenticateClaim(body, ''), /configured/);
  assert.throws(() => authenticateClaim({ ...body, address: Wallet.createRandom().address }, digest), /signature/);
  assert.throws(() => authenticateClaim(body, '0'.repeat(64)), /Unknown/);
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
