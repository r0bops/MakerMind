import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeProfile, executorUaid, profileChunk, resolveExecutorUaid } from '../testnet-identity.mjs';

const account = '0.0.11719995';
const key = '03bd4badb1bbab14a7a845e9a227383ca373ff15be99ed16e956480ea800582d64';
const did = 'did:key:zQ3shsP37V8UT9A6MzbufNYXZQJTk81mzEkJCDaJjFNXojQMq';

test('the testnet UAID is reversible to the executor account and compressed DID key', () => {
  const uaid = executorUaid(account, key);
  assert.deepEqual(resolveExecutorUaid(uaid), { account, key, did });
  assert.throws(() => resolveExecutorUaid(uaid.replace('nativeId=hedera:testnet:0.0.11719995',
    'nativeId=hedera:testnet:0.0.999')), /Invalid MakerMind/);
  assert.throws(() => resolveExecutorUaid(uaid.replace('hedera:testnet', 'hedera:mainnet')), /Invalid MakerMind/);
});

test('an HCS-1 profile round-trips and fails when its published memo hash differs', () => {
  const profile = { type: 1, display_name: 'MakerMind Testnet Executor', uaid: executorUaid(account, key) };
  const { memo, chunk } = profileChunk(profile);
  assert.deepEqual(decodeProfile(memo, chunk), profile);
  assert.throws(() => decodeProfile(`${'0'.repeat(64)}:brotli:base64`, chunk), /hash mismatch/);
  assert.throws(() => decodeProfile(memo, { ...chunk, o: 1 }), /Invalid HCS-1/);
});
