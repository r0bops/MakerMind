import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrivateKey, Transaction } from '@hiero-ledger/sdk';
import { prepareAuditProposal, prepareAuditTopic } from '../mainnet-audit.mjs';
import { openPublishedRecord } from '../record-store.mjs';
import { sha256 } from '../trail.mjs';

test('mainnet topic belongs to the owner, and the encrypted proposal restores from either copy', async (t) => {
  const owner = '0.0.888',
    executor = '0.0.889',
    topic = '0.0.890';
  const admin = PrivateKey.generateED25519(),
    key = PrivateKey.generateECDSA();
  const registered = { _type: 'ECDSA_SECP256K1', key: key.publicKey.toStringRaw() };
  const rows = new Map([
    [
      'accounts/' + owner,
      { account: owner, deleted: false, key: { _type: 'ED25519', key: admin.publicKey.toStringRaw() } },
    ],
    ['accounts/' + executor, { account: executor, deleted: false, key: registered }],
    ['topics/' + topic, { topic_id: topic, deleted: false, submit_key: registered, custom_fees: { fixed_fees: [] } }],
  ]);
  const query = async (path) => rows.get(path);
  const prep = await prepareAuditTopic(owner, executor, query);
  const decode = (raw) => Transaction.fromBytes(Buffer.from(raw.unsignedTransaction, 'base64'));
  const creation = decode(prep);
  assert.equal(creation.autoRenewAccountId.toString(), owner);
  assert.equal(creation.submitKey.toStringRaw(), registered.key);
  assert.equal(creation.adminKey.toStringRaw(), admin.publicKey.toStringRaw());
  const report = {
    mode: 'unsigned-rehearsal',
    rebalance: { status: 'unsigned-proposal' },
    markets: { hedera: { chainId: 295 }, ethereum: { chainId: 1 } },
    validUntil: 100,
  };
  report.evidenceHash = sha256(report);
  const dir = mkdtempSync(join(tmpdir(), 'mm-audit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = {
    executor,
    topic,
    key,
    recordKey: 'ab'.repeat(32),
    store: join(dir, 'primary'),
    backup: join(dir, 'backup'),
    query,
    now: () => 5000,
  };
  const prepared = await prepareAuditProposal(report, cfg);
  const tx = decode(prepared);
  assert.equal(tx.topicId.toString(), topic);
  const publicRecord = JSON.parse(Buffer.from(tx.message));
  assert.equal(publicRecord.type, 'PROPOSAL');
  assert.equal(publicRecord.payload.sealed, true);
  assert(!Buffer.from(tx.message).toString().includes('unsigned-rehearsal'));
  for (const path of [cfg.store, cfg.backup])
    assert.deepEqual(openPublishedRecord(publicRecord, { path, recordKey: cfg.recordKey }).message.payload, report);
  await assert.rejects(prepareAuditProposal({ ...report, mode: 'live' }, cfg), /complete mainnet/);
  await assert.rejects(prepareAuditProposal(report, { ...cfg, now: () => 100000 }), /expired/);
});
