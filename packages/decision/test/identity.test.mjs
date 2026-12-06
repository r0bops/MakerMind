import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrivateKey } from '@hiero-ledger/sdk';
import { topicMessages } from '../coordination.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentProfile, agentUaid, decodeProfile, executorUaid, profileChunk, provisionDeskProfiles, resolveExecutorUaid } from '../testnet-identity.mjs';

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
  const connection = { topic: '0.0.123' };
  const entry = i => ({ topic_id: connection.topic, sequence_number: i, consensus_timestamp: '1796527944.' + String(i).padStart(9, '0'),
    message: Buffer.from('record ' + i).toString('base64'), payer_account_id: '0.0.42' });
  const lookup = async path => {
    pages.push(path);
    if (path.includes('order=desc')) return { messages: [entry(101)], links: { next: 'older page' } };
    if (path.includes('gte:1&')) return {
      messages: Array.from({ length: 100 }, (_, i) => entry(i + 1)), links: { next: 'another page' },
    };
    assert.match(path, /gte:101&timestamp=lte:1796527944.000000101$/);
    return { messages: [entry(101)], links: { next: null } };
  };
  assert.equal((await topicMessages(connection, lookup)).at(-1).sequence_number, 101);
  assert.equal(pages.length, 3);
  for (const rows of [[], [entry(2)], [entry(1), entry(1)], [{ ...entry(1), topic_id: '0.0.99' }], [entry(1)]]) {
    await assert.rejects(topicMessages(connection, path => path.includes('order=desc') ? lookup(path) :
      { messages: rows, links: { next: null } }), /did not advance|mismatched|before the observed head/);
  }
  await assert.rejects(topicMessages(connection, lookup, entry(30).consensus_timestamp), /topic head/);
});

test('dedicated provisioning verifies both roles before spending and resumes only the missing profile', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mm-profiles-')), prefix = join(dir, 'desk');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const coordination = { topic: '0.0.10', analyst: '0.0.11', risk: '0.0.12' };
  const manifest = { network: 'hedera:testnet', owner: '0.0.1', vault: '0.0.2', coordination };
  const keys = {}, accounts = {}, reports = {}, published = [];
  for (const [index, role] of ['analyst', 'risk'].entries()) {
    const key = PrivateKey.generateECDSA();
    keys[role] = key;
    const account = coordination[role];
    accounts['accounts/' + account] = { account, deleted: false, memo: '', key: { _type: 'ECDSA_SECP256K1', key: key.publicKey.toStringRaw() } };
    reports[role] = { account, uaid: agentUaid(account, key.publicKey.toStringRaw()), profileTopic: '0.0.' + (20 + index) };
    writeFileSync(prefix + '.' + role + '-secret.json', JSON.stringify(key.toStringRaw()));
  }
  const services = {
    checkConnection: async value => assert.equal(value, coordination),
    accountRead: async path => accounts[path],
    publish: async (role, path, connection, key) => {
      assert.equal(path, prefix + '.profile');
      assert.equal(connection, coordination);
      assert.equal(key.toStringRaw(), keys[role].toStringRaw());
      published.push(role);
      accounts['accounts/' + coordination[role]].memo = 'hcs-11:hcs://1/' + reports[role].profileTopic;
      return reports[role];
    },
    verify: async (uaid, connection) => {
      assert.equal(connection, coordination);
      return Object.values(reports).find(report => report.uaid === uaid);
    },
  };
  const riskSecret = prefix + '.risk-secret.json';
  writeFileSync(riskSecret, JSON.stringify(keys.analyst.toStringRaw()));
  await assert.rejects(provisionDeskProfiles(prefix, manifest, services), /differs from the registered risk/);
  assert.deepEqual(published, []);
  writeFileSync(riskSecret, JSON.stringify(keys.risk.toStringRaw()));
  await assert.rejects(provisionDeskProfiles(prefix, manifest, { ...services, publish: async (...args) => {
    if (args[0] === 'risk') throw new Error('interrupted');
    return services.publish(...args);
  } }), /interrupted/);
  rmSync(prefix + '.analyst-secret.json');
  const result = await provisionDeskProfiles(prefix, manifest, services);
  assert.deepEqual(published, ['analyst', 'risk']);
  assert.deepEqual(result, { network: manifest.network, owner: manifest.owner, vault: manifest.vault, connectionTopic: coordination.topic, profiles: reports });
  rmSync(riskSecret);
  assert.deepEqual(await provisionDeskProfiles(prefix, manifest, services), result);
  assert.deepEqual(published, ['analyst', 'risk']);
});

test('a saved connection transaction ID is never consumed as the public desk manifest', t => {
  const dir = mkdtempSync(join(tmpdir(), 'mm-connection-journal-')), prefix = join(dir, 'desk');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scope = { owner: '0.0.11', vault: '0.0.22', network: 'hedera:testnet' };
  const txId = '0.0.33@1796527941.848384458';
  writeFileSync(prefix + '.desk.json', JSON.stringify(scope));
  writeFileSync(prefix + '.connection.json', JSON.stringify(txId));
  const args = [fileURLToPath(new URL('../testnet-coordination.mjs', import.meta.url)), prefix, '--desk', scope.owner, scope.vault, '--with-profiles'];
  const options = { env: { HEDERA_NETWORK: 'testnet' }, stdio: 'pipe' };
  assert.throws(() => execFileSync(process.execPath, args, options), /Funded Hedera testnet operator required/);
  const newJournal = { kind: 'hedera-testnet-provision', txId, nodes: ['0.0.3'], digest: 'a'.repeat(64) };
  writeFileSync(prefix + '.connection.json', JSON.stringify(newJournal));
  assert.throws(() => execFileSync(process.execPath, args, options), /Funded Hedera testnet operator required/);
  writeFileSync(prefix + '.desk-connection.json', JSON.stringify({ ...scope, owner: '0.0.12' }));
  assert.throws(() => execFileSync(process.execPath, args, options), /different desk/);
  assert.deepEqual(JSON.parse(readFileSync(prefix + '.connection.json', 'utf8')), newJournal);
});
