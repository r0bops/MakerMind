import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AccountCreateTransaction, AccountUpdateTransaction, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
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
