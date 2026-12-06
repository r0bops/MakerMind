// Only the explicitly reviewed publish operation opens a mainnet SDK client.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AccountCreateTransaction, Client, Hbar, KeyList, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
import { sendProvisionTransaction } from './testnet-provision-transaction.mjs';
import { historicalProvisionReceipt } from './testnet-provision-receipt.mjs';
import { canonical } from './trail.mjs';
import { readAccount } from '../../scaffold/operator-profile.mjs';

const mirror = 'https://mainnet-public.mirrornode.hedera.com/api/v1/';
const accountPattern = /^0\.0\.[1-9]\d*$/;
const hash = value => createHash('sha256').update(value).digest('hex');
const fundingTarget = '2.5'; // Covers two setup fee caps, Risk's starting balance and one publication.
export async function queryMainnet(path) {
  const response = await fetch(mirror + path, { redirect: 'error', signal: AbortSignal.timeout(12_000) });
  if (response.status === 404) return null;
  assert(response.ok, 'Hedera mainnet mirror returned HTTP ' + response.status);
  return response.json();
}
async function load(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}
async function store(file, data, exclusive = false) {
  const temp = file + '.' + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx', flush: true });
    if (!exclusive) return await rename(temp, file);
    try { await link(temp, file); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  } finally { await rm(temp, { force: true }); }
}
function scope(directory, profile) {
  assert(directory && profile?.network === 'mainnet' && profile.desk, 'Open a saved mainnet desk.');
  return join(directory, 'mainnet-chat-' + hash(profile.owner.toLowerCase() + '/' + profile.agentAccount.toLowerCase()).slice(0, 24));
}
async function signers(dir, create) {
  const file = join(dir, 'signers.json');
  let keys = await load(file);
  if (!keys && create) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await store(file, ['analyst', 'risk'].map(() => PrivateKey.generateECDSA().toStringRaw()), true);
    keys = await load(file);
  }
  return keys?.map(k => PrivateKey.fromStringECDSA(k));
}

export function conversationMessages(intent, proposalSequence) {
  const { id, step, scenario, choice, verdict, reason, price } = intent;
  const base = { app: 'MakerMind', v: 1, mode: 'paper', decision: id, step, scenario };
  const proposal = { ...base, role: 'Analyst', to: 'Risk Officer', action: choice, paperUsdcPerWeth: price };
  const reply = { ...base, role: 'Risk Officer', to: 'Analyst', verdict, reason, proposalSequence };
  return { proposal, reply };
}
export async function verifyConversation(record, query = queryMainnet) {
  assert(accountPattern.test(record.topic) && accountPattern.test(record.analyst) && accountPattern.test(record.risk)
    && record.risk !== record.analyst, 'Invalid mainnet identities.');
  const { topic, analyst, risk, sequences, txIds, intent } = record;
  assert(sequences.every(n => Number.isSafeInteger(n) && n > 0) && sequences.length === 2 && sequences[1] > sequences[0], 'Invalid consensus order.');
  const items = conversationMessages(intent, sequences[0]);
  const identities = await Promise.all([analyst, risk].map(async (id, i) => {
    const account = await query('accounts/' + id);
    assert(account?.account === id && account.deleted === false && account.key?._type === 'ECDSA_SECP256K1' &&
      account.key.key === record.publicKeys[i], 'Mainnet role identity could not be verified.');
    return { id, publicKey: account.key.key, url: 'https://hashscan.io/mainnet/account/' + id };
  }));
  const messages = await Promise.all(sequences.map(async (sequence, i) => {
    const id = [analyst, risk][i], body = i ? items.reply : items.proposal, tx = txIds[i];
    assert(/^0\.0\.\d+-\d+-\d{9}$/.test(tx), 'Invalid mainnet transaction reference.');
    const [msg, transactions] = await Promise.all([query('topics/' + topic + '/messages/' + sequence), query('transactions/' + tx)]);
    assert(msg?.topic_id === topic && msg.sequence_number === sequence && msg.payer_account_id === id &&
      msg.message === Buffer.from(canonical(body)).toString('base64') && transactions?.transactions?.some(row =>
        row.transaction_id === tx && tx.startsWith(id + '-') && row.nonce === 0 && !row.scheduled &&
        row.entity_id === topic && row.name === 'CONSENSUSSUBMITMESSAGE' && row.result === 'SUCCESS' && row.consensus_timestamp === msg.consensus_timestamp),
      'Waiting for the mainnet mirror to verify the message and its transaction.');
    return { sequence, body, at: msg.consensus_timestamp, account: id,
      messageUrl: mirror + 'topics/' + topic + '/messages/' + sequence, txUrl: 'https://hashscan.io/mainnet/transaction/' + tx };
  }));
  return { decision: intent.id, step: intent.step, topic, identities, messages };
}

export async function conversationState(directory, profile, create = false) {
  const dir = scope(directory, profile), keys = await signers(dir, create);
  if (!keys) return { prepared: false };
  const address = '0x' + keys[0].publicKey.toEvmAddress();
  const [account, record, pending] = await Promise.all([queryMainnet('accounts/' + address), load(join(dir, 'published.json')), load(join(dir, 'pending.json'))]);
  if (account) assert(account.deleted === false && account.evm_address?.toLowerCase() === address.toLowerCase(), 'Mainnet funding address mismatch.');
  const ownerAddress = /^0x[0-9a-f]{40}$/i.test(profile.owner) ? profile.owner : (await readAccount('mainnet', profile.owner, 'owner')).address;
  let proof, verificationError;
  if (record) {
    try { proof = await verifyConversation(record); } catch (e) { verificationError = e.message; }
  }
  return { prepared: true, address, ownerAddress, verificationError, target: fundingTarget, balanceTinybar: account?.balance?.balance ?? 0,
    analyst: account?.account, setup: Boolean(await load(join(dir, 'roles.json'))), pending: pending?.id, proof };
}
async function submit(client, dir, name, tx, cap) {
  return sendProvisionTransaction(client, join(dir, name + '.journal'), tx.setMaxTransactionFee(new Hbar(cap)), {
    journalKind: 'hedera-mainnet-chat', historical: (id, payer, op) => historicalProvisionReceipt(id, payer, op, queryMainnet),
  });
}
export async function publishConversation(directory, profile, book, requested) {
  const dir = scope(directory, profile), keys = await signers(dir, false);
  assert(keys, 'Prepare the agent identities first.');
  const current = await load(join(dir, 'published.json'));
  if (current?.intent.id === requested) {
    if ((await load(join(dir, 'pending.json')))?.id === requested) await rm(join(dir, 'pending.json'), { force: true });
    return verifyConversation(current);
  }
  const pendingFile = join(dir, 'pending.json');
  let intent = await load(pendingFile);
  if (!intent) {
    const row = book?.history.at(-1);
    assert(row && requested === book.id, 'Select a completed paper step.');
    intent = { id: book.id, step: row.step, scenario: row.scenario, choice: row.choice, price: row.price,
      verdict: row.verdict, reason: row.reason.slice(0, 220) };
    await store(pendingFile, intent, true);
    intent = await load(pendingFile);
  }
  assert(intent.id === requested, 'Finish the pending conversation first.');
  const alias = '0x' + keys[0].publicKey.toEvmAddress();
  const account = await queryMainnet('accounts/' + alias);
  assert(accountPattern.test(account?.account) && !account.deleted && account.evm_address?.toLowerCase() === alias.toLowerCase(), 'Fund the dedicated Analyst wallet first.');
  const analyst = account.account;
  const clientFor = (id, key) => Client.forMainnet().setOperator(id, key).setRequestTimeout(25000).setMaxAttempts(3);
  const client = clientFor(analyst, keys[0]);
  let reviewer;
  try {
    let roles = await load(join(dir, 'roles.json'));
    if (!roles) {
      const topicReceipt = await submit(client, dir, 'topic', new TopicCreateTransaction().setTopicMemo('MakerMind mainnet paper decisions')
        .setAdminKey(keys[0].publicKey).setSubmitKey(new KeyList(keys.map(k => k.publicKey), 1)), 1);
      const riskReceipt = await submit(client, dir, 'risk', new AccountCreateTransaction().setKeyWithoutAlias(keys[1].publicKey)
        .setAccountMemo('MakerMind paper Risk Officer').setInitialBalance(new Hbar(0.2)), 1);
      roles = { analyst, risk: riskReceipt.accountId.toString(), topic: topicReceipt.topicId.toString() };
      await store(join(dir, 'roles.json'), roles);
    }
    assert(roles.analyst === analyst, 'Mainnet publisher account changed.');
    reviewer = clientFor(roles.risk, keys[1]);
    const sequences = [], txIds = [];
    for (const [index, role] of ['proposal', 'reply'].entries()) {
      const body = canonical(conversationMessages(intent, sequences[0])[role]);
      assert(Buffer.byteLength(body) <= 1024, 'The message exceeds one HCS chunk.');
      const name = intent.id + '-' + role;
      const receipt = await submit(index ? reviewer : client, dir, name,
        new TopicMessageSubmitTransaction().setTopicId(roles.topic).setMaxChunks(1).setMessage(body), 0.1);
      sequences.push(Number(receipt.topicSequenceNumber.toString()));
      const { txId } = await load(join(dir, name + '.journal'));
      txIds.push(txId.replace(/@(\d+)\.(\d+)$/, (_, sec, nanos) => '-' + sec + '-' + nanos.padStart(9, '0')));
    }
    const record = { ...roles, sequences, txIds, intent, publicKeys: keys.map(k => k.publicKey.toStringRaw()) };
    await store(join(dir, 'published.json'), record);
    await rm(pendingFile, { force: true });
    return await verifyConversation(record);
  } finally { reviewer?.close(); client.close(); }
}
