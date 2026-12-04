import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrivateKey } from '@hiero-ledger/sdk';
import { sha256, signRecord, TRAIL_ORDER, verifyTrail } from '../trail.mjs';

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
