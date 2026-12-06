import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PrivateKey } from '@hiero-ledger/sdk';
import { findSealedRecord, openPublishedRecord, saveSealedRecord, verifyPublishedDisclosure } from '../record-store.mjs';
import { canonical, signRecord } from '../trail.mjs';

const key = PrivateKey.generateECDSA();
const recordKey = 'c3'.repeat(32);
const payload = { action: 'reduce-60', units: '101512499' };
const store = () => join(mkdtempSync(join(tmpdir(), 'makermind-records-')), 'sealed.jsonl');
const context = (network) => ({ v: 1, network, vault: '0.0.1', nonce: '1' });

test('a public testnet record is not stored and opens as it is', () => {
  const path = store();
  const message = signRecord(context('hedera:testnet'), 'PROPOSAL', payload, key, { recordKey });
  assert.equal(saveSealedRecord(message, { topic: '0.0.2', sequence: '1' }, path), false);
  assert.deepEqual(openPublishedRecord(message, { recordKey, path }), { message, disclosure: null });
});

test('the owner stores a mainnet record and reads it back from the published message', () => {
  const path = store();
  const signed = signRecord(context('hedera:mainnet'), 'PROPOSAL', payload, key, { recordKey });
  assert.equal(saveSealedRecord(signed, { topic: '0.0.2', sequence: '7' }, path), true);
  // What a reader gets from the Mirror Node: the published JSON only.
  const published = JSON.parse(canonical(signed));
  assert.equal(published.sealed, undefined);
  assert.ok(findSealedRecord(published.payload.cipherHash, path));
  const { message, disclosure } = openPublishedRecord(published, { recordKey, path });
  assert.deepEqual(message.payload, payload);
  assert.ok(verifyPublishedDisclosure(published, disclosure));
  assert.throws(() => verifyPublishedDisclosure(published, { ...disclosure, payload: { action: 'keep-position' } }),
    /does not match the published commitment/);
});

test('a record missing from the store or opened with the wrong key fails', () => {
  const path = store();
  const signed = signRecord(context('hedera:mainnet'), 'PROPOSAL', payload, key, { recordKey });
  const published = JSON.parse(canonical(signed));
  assert.throws(() => openPublishedRecord(published, { recordKey, path }), /not in the owner store/);
  saveSealedRecord(signed, {}, path);
  assert.throws(() => openPublishedRecord(published, { recordKey: 'd4'.repeat(32), path }));
});

test('a torn append preserves recoverable records and rejects an unsaved ciphertext', () => {
  const path = store();
  const record = () => signRecord(context('hedera:mainnet'), 'PROPOSAL', payload, key, { recordKey });
  const first = record(), next = record();
  saveSealedRecord(first, {}, path);
  appendFileSync(path, '{"type":"PRO');
  assert.deepEqual(openPublishedRecord(first, { recordKey, path }).message.payload, payload);
  assert.throws(() => saveSealedRecord(JSON.parse(canonical(next)), {}, path), /ciphertext/);
  assert.throws(() => saveSealedRecord({ ...next, sealed: first.sealed }, {}, path), /ciphertext/);
  saveSealedRecord(next, {}, path);
  for (const entry of [first, next]) {
    assert.deepEqual(openPublishedRecord(entry, { recordKey, path }).message.payload, payload);
  }
});
