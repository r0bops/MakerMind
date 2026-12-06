import { topicMessages } from '../coordination.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentProfile, agentUaid, decodeProfile, executorUaid, profileChunk, resolveExecutorUaid } from '../testnet-identity.mjs';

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

test('an Analyst or Risk Officer profile names its role and its side of the HCS-10 connection', () => {
  const connection = { topic: '0.0.11720942', analyst: '0.0.11720934', analystInbound: '0.0.11720938',
    risk: '0.0.11720937', riskInbound: '0.0.11720939' };
  const uaid = agentUaid(connection.risk, key);
  assert.equal(resolveExecutorUaid(uaid).account, connection.risk);
  const profile = agentProfile('risk', uaid, connection);
  assert.deepEqual(profile.properties, { role: 'risk', connectionTopic: '0.0.11720942', inboundTopic: '0.0.11720939' });
  assert.equal(profile.display_name, 'MakerMind Testnet Risk Officer');
  assert.equal(agentProfile('analyst', uaid, connection).properties.inboundTopic, '0.0.11720938');
  assert.throws(() => agentProfile('executor', uaid, connection), /analyst or the risk/);
  const { memo, chunk } = profileChunk(profile);
  assert.deepEqual(decodeProfile(memo, chunk), profile);
});

test('profile history includes later topic pages and rejects a stalled cursor', async () => {
  const pages = [];
  const lookup = async (path) => {
    pages.push(path);
    if (path.endsWith('gte:1')) return {
      messages: Array.from({ length: 100 }, (_, i) => ({ sequence_number: i + 1 })), links: { next: 'another page' },
    };
    assert.ok(path.endsWith('gte:101'));
    return { messages: [{ sequence_number: 101 }], links: { next: null } };
  };
  const connection = { topic: '0.0.123' };
  assert.equal((await topicMessages(connection, lookup)).at(-1).sequence_number, 101);
  assert.equal(pages.length, 2);
  await assert.rejects(topicMessages(connection, async () => ({ messages: [], links: { next: 'another page' } })), /did not advance/);
});
