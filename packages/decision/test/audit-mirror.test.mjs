import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { openPublishedRecord, saveSealedRecord } from '../record-store.mjs';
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

test('record CLI authenticates the requested mainnet message before opening or verifying it', async t => {
  const account = '0.0.42', topic = '0.0.101', key = PrivateKey.generateECDSA(), recordKey = '02'.repeat(32);
  const publicKey = { _type: 'ECDSA_SECP256K1', key: key.publicKey.toStringRaw() };
  const record = signRecord({ v: 1, network: 'hedera:mainnet', signer: account }, 'PROPOSAL', { action: 'HOLD' }, key, { recordKey });
  const dir = await mkdtemp(join(tmpdir(), 'record-read-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'store'), disclosureFile = join(dir, 'disclosure.json');
  saveSealedRecord(record, { topic, sequence: 1 }, path);
  const { disclosure } = openPublishedRecord(record, { path, recordKey });
  await writeFile(disclosureFile, JSON.stringify(disclosure));
  const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64');
  const row = { topic_id: topic, sequence_number: 1, payer_account_id: account, message: encode(record) };
  const resources = {
    ['/topics/' + topic]: { topic_id: topic, deleted: false, submit_key: publicKey },
    ['/accounts/' + account]: { account, deleted: false, key: publicKey },
    ['/topics/' + topic + '/messages/1']: row,
  };
  const server = createServer((req, res) => {
    const data = resources[req.url];
    res.writeHead(data ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data ?? {}));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const env = { ...process.env, HEDERA_NETWORK: 'mainnet', MAKERMIND_HEDERA_MIRROR_URL: 'http://127.0.0.1:' + server.address().port,
    MAKERMIND_MAINNET_AUDIT_TOPIC: topic, MAKERMIND_MAINNET_AUDIT_EXECUTOR: account, MAKERMIND_RECORD_STORE: path, MAKERMIND_RECORD_KEY: recordKey };
  const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));
  const run = command => promisify(execFile)(process.execPath, [cli, command, topic, '1', ...(command === 'verify' ? [disclosureFile] : [])], { env });
  assert.deepEqual(JSON.parse((await run('open')).stdout).record.payload, { action: 'HOLD' });
  assert.equal(JSON.parse((await run('verify')).stdout).verified, true);
  row.message = encode({ ...record, signature: '00'.repeat(64) });
  for (const command of ['verify', 'open']) {
    await assert.rejects(run(command), err => err.stdout === '' && /Invalid signature/.test(err.stderr));
  }
  row.message = encode(record);
  row.sequence_number = 2;
  await assert.rejects(run('verify'), /sequence or payer does not match/);
  row.sequence_number = 1;
  row.payer_account_id = '0.0.43';
  await assert.rejects(run('open'), /sequence or payer does not match/);
});
