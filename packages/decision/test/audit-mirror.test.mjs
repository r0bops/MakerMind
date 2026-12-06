import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrivateKey } from '@hiero-ledger/sdk';
import { mainnetCommitments, recordMirror } from '../audit-mirror.mjs';
import { signRecord } from '../trail.mjs';

test('mainnet activity verifies the publisher and returns public commitments only', async () => {
  const key = PrivateKey.generateECDSA();
  const account = '0.0.42', topic = '0.0.101';
  const publicKey = { _type: 'ECDSA_SECP256K1', key: key.publicKey.toStringRaw() };
  const context = { v: 1, network: 'hedera:mainnet', signer: account };
  const record = signRecord(context, 'PROPOSAL', { privateDecision: 'keep' }, key, { recordKey: '01'.repeat(32) });
  const row = (sequence, message) => ({ payer_account_id: account, topic_id: topic, sequence_number: sequence,
    message: Buffer.from(JSON.stringify(message)).toString('base64') });
  const rows = [row(1, record), row(2, { ...record, signature: '00'.repeat(64) }), { ...row(3, record), payer_account_id: '0.0.43' },
    row(4, signRecord({ ...context, network: 'hedera:testnet' }, 'PROPOSAL', { action: 'keep' }, key))];
  const mirror = recordMirror('mainnet');
  const registered = { topic_id: topic, deleted: false, submit_key: publicKey };
  const request = async url => {
    const values = { ['/accounts/' + account]: { account, deleted: false, key: publicKey }, ['/topics/' + topic]: registered,
      ['/topics/' + topic + '/messages?order=desc&limit=25']: { messages: rows } };
    assert.ok(url.startsWith(mirror + '/'));
    return Response.json(values[url.slice(mirror.length)]);
  };
  const { records, examined } = await mainnetCommitments(topic, account, request);
  assert.equal(examined, 4);
  assert.deepEqual(records, [{ sequence: 1, type: 'PROPOSAL', commitment: record.payload.commitment, url: mirror + '/topics/0.0.101/messages/1' }]);
  registered.submit_key = { ...publicKey, key: PrivateKey.generateECDSA().publicKey.toStringRaw() };
  await assert.rejects(mainnetCommitments(topic, account, request), /do not match/);
  assert.throws(() => recordMirror('other'), /testnet or mainnet/);
});
