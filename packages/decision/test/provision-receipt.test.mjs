import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sendProvisionTransaction } from '../testnet-provision-transaction.mjs';
import { test } from 'node:test';
import { AccountCreateTransaction, AccountUpdateTransaction, Client, Hbar, PrivateKey, Status, TopicCreateTransaction, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
import { historicalProvisionReceipt } from '../testnet-provision-receipt.mjs';

const payer = '0.0.42', entity = '0.0.54', at = '1796527946.504712104';
const id = payer + '@1796527941.848384458', native = payer + '-1796527941-848384458';
const key = PrivateKey.generateECDSA().publicKey;
const memo = 'hcs-11:hcs://1/0.0.61';
function archive(name, data, patch = {}) {
  const row = { transaction_id: native, result: 'SUCCESS', scheduled: false, nonce: 0, name, consensus_timestamp: at, entity_id: entity, ...patch };
  return async path => {
    if (path === 'transactions/' + native) return { transactions: [{ ...row, result: 'DUPLICATE_TRANSACTION' }, row] };
    assert.equal(Object.hasOwn(data, path), true, path);
    return data[path];
  };
}

test('expired provisioning receipts recover accounts, topics, messages and profile memos from consensus', async () => {
  const recover = (tx, name, data) => historicalProvisionReceipt(id, payer, tx, archive(name, data));
  const accounts = { ['accounts/' + entity]: { account: entity, deleted: false, created_timestamp: at, memo,
    key: { _type: 'ECDSA_SECP256K1', key: key.toStringRaw() } } };
  assert.deepEqual(await recover(new AccountCreateTransaction().setKeyWithoutAlias(key), 'CRYPTOCREATEACCOUNT', accounts), { accountId: entity });
  assert.deepEqual(await recover(new AccountUpdateTransaction().setAccountId(entity).setAccountMemo(memo), 'CRYPTOUPDATEACCOUNT', accounts), { accountId: entity });
  const topic = { topic_id: entity, created_timestamp: at, deleted: false, memo: 'registration' };
  assert.deepEqual(await recover(new TopicCreateTransaction().setTopicMemo(topic.memo), 'CONSENSUSCREATETOPIC',
    { ['topics/' + entity]: topic }), { topicId: entity });
  const message = { topic_id: entity, consensus_timestamp: at, sequence_number: 6, payer_account_id: payer, message: Buffer.from('request').toString('base64') };
  const tx = new TopicMessageSubmitTransaction().setTopicId(entity).setMessage('request');
  assert.deepEqual(await recover(tx, 'CONSENSUSSUBMITMESSAGE', { ['topics/messages/' + at]: message }), { topicSequenceNumber: 6 });
  for (const change of [{ message: 'b3RoZXI=' }, { payer_account_id: entity }, { topic_id: payer }, { sequence_number: 0 }]) {
    await assert.rejects(recover(tx, 'CONSENSUSSUBMITMESSAGE', { ['topics/messages/' + at]: { ...message, ...change } }), /does not match/);
  }
  assert.equal(await historicalProvisionReceipt(id, payer, tx, async () => null), null);
  await assert.rejects(historicalProvisionReceipt(id, entity, tx, async () => null), /payer differs/);
  await assert.rejects(historicalProvisionReceipt(id, payer, tx, archive('CONSENSUSSUBMITMESSAGE', {}, { result: 'FAIL_INVALID' })), /successful parent/);
  await assert.rejects(recover(new TopicCreateTransaction().setTopicMemo('wrong'), 'CONSENSUSCREATETOPIC', { ['topics/' + entity]: topic }), /does not match/);
});

test('an interrupted provisioning call resumes the same bytes and ID within the valid window', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'makermind-provision-'));
  const client = Client.forNetwork({ '127.0.0.1:50211': '0.0.3' }).setOperator(payer, PrivateKey.generateECDSA());
  t.after(() => { client.close(); rmSync(dir, { recursive: true, force: true }); });
  const operations = [
    () => new TopicCreateTransaction().setTopicMemo(memo).setSubmitKey(key),
    () => new AccountCreateTransaction().setKeyWithoutAlias(key).setInitialBalance(new Hbar(5)),
    () => new TopicMessageSubmitTransaction().setMaxChunks(1).setTopicId(entity).setMessage('profile'),
    () => new AccountUpdateTransaction().setAccountId(entity).setAccountMemo(memo),
  ];
  for (const [index, build] of operations.entries()) {
    const file = join(dir, String(index));
    let bytes;
    await assert.rejects(sendProvisionTransaction(client, file, build(), {
      submit: async (_, tx) => { bytes = tx.toBytes(); throw new Error('stopped before submission'); },
    }), /stopped before submission/);
    const saved = JSON.parse(readFileSync(file));
    const services = { historical: async () => null, getReceipt: async (_, id) => id,
      submit: async (_, tx) => {
        assert.equal(tx.regenerateTransactionId, false);
        assert.deepEqual(bytes, tx.toBytes());
        assert.equal(tx.transactionId.toString(), saved.txId);
        throw Object.assign(new Error('already submitted'), { status: Status.DuplicateTransaction });
      } };
    assert.equal(await sendProvisionTransaction(client, file, build(), services), saved.txId);
    await assert.rejects(sendProvisionTransaction(client, file, build().setTransactionMemo('other terms'), services), /terms differ/);
    const noBroadcast = { ...services, submit: async () => assert.fail('unexpected broadcast') };
    assert.equal(await sendProvisionTransaction(client, file, build(), { ...noBroadcast, now: () => Date.now() + 3600000 }), saved.txId);
    assert.equal(await sendProvisionTransaction(client, file, build(), { ...noBroadcast, historical: async () => 'consensus' }), 'consensus');
    for (const legacy of [saved.txId, JSON.stringify(saved.txId)]) {
      writeFileSync(file, legacy);
      assert.equal(await sendProvisionTransaction(client, file, build(), noBroadcast), saved.txId);
    }
  }
});
