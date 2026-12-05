import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrivateKey } from '@hiero-ledger/sdk';
import { canonical, hasRecordSignature, openPayload, openRecord, recordPrivacy, sha256, signRecord, TRAIL_ORDER,
  verifyDisclosure, verifyTrail } from '../trail.mjs';

const key = PrivateKey.generateECDSA();
const pub = key.publicKey.toStringRaw();
const context = { v: 1, network: 'hedera:testnet', nonce: '4', expiry: 1_796_342_000, mandateVersion: 'test',
  evidenceHash: sha256({ forecast: 'synthetic', candidates: [60, 90] }) };
const payloads = [
  { action: 'reduce-60' },
  { selected: 'reduce-60', vetoes: [{ id: 'reduce-90', reason: 'MANDATE_SIZE_LIMIT' }] },
  { serial: '488', units: '101512499' },
  { status: 'SUCCESS', serial: '488', units: '101512499', txHash: 'testnet-receipt' },
];

function records() {
  return TRAIL_ORDER.map((type, index) => ({ sequence: String(index + 10),
    message: signRecord(context, type, payloads[index], key) }));
}

test('the signed trail rebuilds the decision and its veto independently', () => {
  const result = verifyTrail(records(), context, pub);
  assert.equal(result.decision, 'reduce-60');
  assert.equal(result.vetoes[0].reason, 'MANDATE_SIZE_LIMIT');
  assert.equal(result.receipt, 'testnet-receipt');
  assert.equal(sha256({ a: 1, b: 2 }), sha256({ b: 2, a: 1 }));
});

test('tampering, missing messages and the wrong signer fail verification', () => {
  const altered = records();
  altered[1].message.payload.vetoes = [{ id: 'reduce-90', reason: 'ALTERED' }];
  assert.throws(() => verifyTrail(altered, context, pub), /record at index 1/);
  assert.throws(() => verifyTrail(records().slice(1), context, pub), /Incomplete/);
  assert.throws(() => verifyTrail(records(), context, PrivateKey.generateECDSA().publicKey.toStringRaw()), /index 0/);
  assert.throws(() => signRecord(context, 'PROPOSAL', { oversized: 'a'.repeat(1024) }, key), /exceeds/);
});

const recordKey = 'a1'.repeat(32);
const mainnet = { ...context, network: 'hedera:mainnet' };
const secret = { action: 'reduce-60', candidates: [['keep-position', '-1072733'], ['reduce-60', '-441095']] };

test('testnet records stay public and are unchanged by the privacy mode', () => {
  assert.equal(recordPrivacy(context), 'public');
  const message = signRecord(context, 'PROPOSAL', secret, key, { recordKey });
  assert.deepEqual(message.payload, secret);
  assert.equal(message.sealed, undefined);
});

test('a mainnet record publishes a signed commitment and no decision content', () => {
  assert.equal(recordPrivacy(mainnet), 'encrypted');
  const message = signRecord(mainnet, 'PROPOSAL', secret, key, { recordKey });
  const published = canonical(message);
  assert.deepEqual(Object.keys(message.payload).sort(), ['cipherHash', 'commitment', 'sealed']);
  assert.ok(!published.includes('reduce-60') && !published.includes('1072733') && !published.includes('ciphertext'));
  assert.ok(hasRecordSignature(message, key.publicKey));
  assert.ok(!Buffer.from(message.sealed.ciphertext, 'base64').toString().includes('reduce-60'));
});

test('the owner can open a mainnet record and anyone can check a disclosure', () => {
  const message = signRecord(mainnet, 'PROPOSAL', secret, key, { recordKey });
  const { payload, salt } = openPayload(message.sealed, recordKey, message.payload);
  assert.deepEqual(payload, secret);
  assert.ok(verifyDisclosure({ payload, salt }, message.payload));
  assert.deepEqual(openRecord(message, message.sealed, recordKey).payload, secret);
  assert.throws(() => verifyDisclosure({ payload: { ...secret, action: 'keep-position' }, salt }, message.payload),
    /does not match the published commitment/);
});

test('a wrong key, an altered ciphertext or a missing key fails closed', () => {
  const message = signRecord(mainnet, 'PROPOSAL', secret, key, { recordKey });
  assert.throws(() => openPayload(message.sealed, 'b2'.repeat(32)));
  const altered = { ...message.sealed, ciphertext: Buffer.from('tampered').toString('base64') };
  assert.throws(() => openRecord(message, altered, recordKey), /does not match the published hash/);
  assert.throws(() => signRecord(mainnet, 'PROPOSAL', secret, key, { recordKey: undefined }), /MAKERMIND_RECORD_KEY/);
});

test('a mainnet trail keeps its signatures and opens back into the readable decisions', () => {
  const opened = TRAIL_ORDER.map((type, index) => {
    const message = signRecord(mainnet, type, payloads[index], key, { recordKey });
    assert.equal(message.payload.sealed, true);
    return { sequence: String(index + 10), message, sealed: message.sealed };
  });
  // The signature covers the published commitment, so it is checked first;
  // the owner then opens each record to read the decision.
  opened.forEach(({ message }) => assert.ok(hasRecordSignature(message, key.publicKey)));
  const decisions = opened.map(({ message, sealed }) => openRecord(message, sealed, recordKey).payload);
  assert.deepEqual(decisions, payloads);
});
