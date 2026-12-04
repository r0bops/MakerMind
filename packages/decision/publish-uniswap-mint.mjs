import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { Client, Hbar, PrivateKey, TopicMessageSubmitTransaction, TransactionId } from '@hiero-ledger/sdk';
import { canonical } from './trail.mjs';
import { verifiedMintRecord } from './verify-uniswap-v4.mjs';

const mode = process.argv[2] ?? 'preview';
assert(['preview', 'submit'].includes(mode), 'Use preview or submit');
const payer = '0.0.11719995';
const topicId = '0.0.11720113';
const mirrorOrigin = 'https://testnet.mirrornode.hedera.com';
const topicPath = '/api/v1/topics/' + topicId;
const fixture = JSON.parse(readFileSync(new URL('./fixtures/robinhood-uniswap-mint.json', import.meta.url), 'utf8'));
const record = await verifiedMintRecord(fixture.terms, fixture.evidence.hash);
assert.equal(canonical(record), canonical(fixture), 'Saved mint evidence differs from finalized Robinhood data');
const message = canonical(record.hcs);
assert(Buffer.byteLength(message) <= 1024, 'Expected a single HCS message');

async function mirror(path) {
  const url = new URL(path, mirrorOrigin);
  assert.equal(url.origin, mirrorOrigin);
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('Mirror Node HTTP ' + response.status + ' for ' + url.pathname);
  return response.json();
}

async function findMessage() {
  let path = topicPath + '/messages?limit=100&order=desc';
  while (path) {
    const page = await mirror(path);
    const found = page.messages.find(row => row.topic_id === topicId && row.payer_account_id === payer &&
      Buffer.from(row.message, 'base64').equals(Buffer.from(message)));
    if (found) return mirrorOrigin + topicPath + '/messages/' + found.sequence_number;
    path = page.links.next;
  }
  return null;
}

// Reuse the same ID after a timeout or concurrent run. Hedera deduplicates by transaction ID.
function publicationId() {
  const directory = join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'makermind', 'hedera-testnet', topicId);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, record.hcs.txHash + '.id');
  try {
    writeFileSync(path, TransactionId.generate(payer).toString(), { flag: 'wx', mode: 0o600, flush: true });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const id = TransactionId.fromString(readFileSync(path, 'utf8'));
  assert.equal(id.accountId.toString(), payer);
  console.log('Publication transaction ID', id.toString(), 'saved in', path);
  return id;
}

async function submit(publicKey) {
  assert(process.env.MAKERMIND_EXECUTOR_KEY, 'Load MAKERMIND_EXECUTOR_KEY for the Hedera topic publisher in this shell');
  const key = PrivateKey.fromStringECDSA(process.env.MAKERMIND_EXECUTOR_KEY);
  assert.equal(key.publicKey.toStringRaw().toLowerCase(), publicKey, 'Signing key does not control the audit topic');
  const client = Client.forTestnet().setOperator(payer, key);
  try {
    const tx = new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(message)
      .setMaxChunks(1).setMaxTransactionFee(new Hbar(1)).setTransactionId(publicationId()).setRegenerateTransactionId(false);
    const result = await tx.execute(client);
    const receipt = await result.getReceipt(client);
    console.log('Hedera receipt', receipt.status.toString(), 'sequence', receipt.topicSequenceNumber.toString());
    for (let i = 0; i < 12; i++) {
      const url = await findMessage();
      if (url) return url;
      await pause(1500);
    }
    throw new Error('Mirror Node is still indexing the receipt. Run preview again to retrieve the verified URL.');
  } finally {
    client.close();
  }
}

const [topic, account, existing] = await Promise.all([mirror(topicPath), mirror('/api/v1/accounts/' + payer), findMessage()]);
assert(topic.topic_id === topicId && !topic.deleted && account.account === payer && !account.deleted);
assert.equal(topic.submit_key?._type, 'ECDSA_SECP256K1');
assert.deepEqual(topic.submit_key, account.key, 'Topic submit key differs from the publisher account key');
assert.deepEqual(topic.custom_fees?.fixed_fees, [], 'Topic charges custom fees');
console.log(JSON.stringify({ network: 'hedera:testnet', topic: topicId, payer, maxFeeHbar: 1, message: JSON.parse(message), existing }, null, 2));
if (mode === 'submit' && !existing) console.log('Verified HCS record', await submit(topic.submit_key.key));
