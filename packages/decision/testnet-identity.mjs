import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';
import { AccountUpdateTransaction, Client, Hbar, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction,
  TransactionReceiptQuery } from '@hiero-ledger/sdk';
import { decodeBase58, encodeBase58, toBeArray } from 'ethers';
import { readAgentMessage, topicMessages, verifyConnection } from './coordination.mjs';
import { historicalProvisionReceipt } from './testnet-provision-receipt.mjs';
import { canonical, verifyTrail } from './trail.mjs';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const PROFILE_PREFIX = 'data:application/json;base64,';
const SECP256K1_PREFIX = Buffer.from([0xe7, 0x01]);
const TESTNET_UAID = /^uaid:did:z([1-9A-HJ-NP-Za-km-z]+);uid=(0\.0\.\d+);registry=makermind;nativeId=hedera:testnet:(0\.0\.\d+)$/;
const PROFILE_MEMO = /^hcs-11:hcs:\/\/1\/(0\.0\.\d+)$/;
const hashBytes = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function executorUaid(account, key) {
  if (!/^0\.0\.\d+$/.test(account) || !/^0[23][a-f\d]{64}$/.test(key)) throw new Error('Invalid Hedera executor identity');
  const identifier = encodeBase58(Buffer.concat([SECP256K1_PREFIX, Buffer.from(key, 'hex')]));
  return `uaid:did:z${identifier};uid=${account};registry=makermind;nativeId=hedera:testnet:${account}`;
}

// The identifier format is the same for every MakerMind agent: the account's public key as a did:key, bound to its Hedera account.
export const agentUaid = executorUaid;
export const AGENT_ROLES = Object.freeze({
  analyst: { name: 'MakerMind Testnet Analyst', key: 'MAKERMIND_HCS_ANALYST_KEY', inbound: 'analystInbound', message: 'PROPOSAL' },
  risk: { name: 'MakerMind Testnet Risk Officer', key: 'MAKERMIND_HCS_RISK_KEY', inbound: 'riskInbound', message: 'RISK_VERDICT' },
});

export function agentProfile(role, uaid, connection) {
  const agent = AGENT_ROLES[role];
  if (!agent) throw new Error('Choose the analyst or the risk agent');
  return { version: '1.0', type: 1, display_name: agent.name, uaid,
    aiAgent: { type: 0, capabilities: [10, 17], model: 'makermind-replay-v1', creator: 'MakerMind' },
    properties: { role, connectionTopic: connection.topic, inboundTopic: connection[agent.inbound] } };
}

export function resolveExecutorUaid(uaid) {
  const match = TESTNET_UAID.exec(uaid);
  if (!match || match[2] !== match[3]) throw new Error('Invalid MakerMind testnet UAID');
  const data = Buffer.from(toBeArray(decodeBase58(match[1])));
  if (data.length !== 35 || !data.subarray(0, 2).equals(SECP256K1_PREFIX) || ![2, 3].includes(data[2])) {
    throw new Error('Expected a compressed secp256k1 did:key identifier');
  }
  return { account: match[3], key: data.subarray(2).toString('hex'), did: `did:key:z${match[1]}` };
}

export function profileChunk(profile) {
  const bytes = Buffer.from(canonical(profile));
  const memo = `${hashBytes(bytes)}:brotli:base64`;
  const chunk = { o: 0, c: PROFILE_PREFIX + brotliCompressSync(bytes).toString('base64') };
  if (Buffer.byteLength(canonical(chunk)) > 1024) throw new Error('Executor profile must fit in one HCS message');
  return { memo, chunk };
}

export function decodeProfile(memo, chunk) {
  if (typeof memo !== 'string' || !/^[a-f\d]{64}:brotli:base64$/.test(memo) || chunk?.o !== 0 ||
      typeof chunk.c !== 'string' || !chunk.c.startsWith(PROFILE_PREFIX)) throw new Error('Invalid HCS-1 profile data');
  const compressed = Buffer.from(chunk.c.slice(PROFILE_PREFIX.length), 'base64');
  const bytes = brotliDecompressSync(compressed, { maxOutputLength: 8192 });
  if (`${hashBytes(bytes)}:brotli:base64` !== memo) throw new Error('HCS-1 content hash mismatch');
  return JSON.parse(bytes.toString('utf8'));
}

async function mirror(path) {
  const response = await fetch(`${MIRROR}/${path}`, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Hedera Mirror Node returned ${response.status} for ${path}`);
  return response.json();
}

const decodeMessage = ({ message }) => JSON.parse(Buffer.from(message, 'base64').toString('utf8'));

async function verify(uaid, report) {
  const resolved = resolveExecutorUaid(uaid);
  const account = await mirror(`accounts/${resolved.account}`);
  const profileTopic = PROFILE_MEMO.exec(account.memo)?.[1];
  if (!profileTopic || account.key?._type !== 'ECDSA_SECP256K1' || account.key.key !== resolved.key ||
      resolved.account !== report.context.signer) throw new Error('UAID does not match the signed decision account or profile memo');

  const [topic, messages, trailTopic] = await Promise.all([
    mirror(`topics/${profileTopic}`), mirror(`topics/${profileTopic}/messages?limit=2&order=asc`), mirror(`topics/${report.topic}`),
  ]);
  if (topic.admin_key !== null || topic.submit_key?.key !== resolved.key || messages.messages.length !== 1 ||
      messages.messages[0].payer_account_id !== resolved.account || trailTopic.submit_key?.key !== resolved.key) {
    throw new Error('Profile or audit topic writer does not match the UAID key');
  }
  const profile = decodeProfile(topic.memo, decodeMessage(messages.messages[0]));
  if (profile.uaid !== uaid || profile.type !== 1 || profile.properties?.decisionTopic !== report.topic ||
      profile.properties?.decisionTx !== report.txHash) throw new Error('Published profile does not identify this decision');

  const records = await Promise.all(report.sequences.map(async (sequence) => {
    const item = await mirror(`topics/${report.topic}/messages/${sequence}`);
    if (item.payer_account_id !== resolved.account) throw new Error('Decision payer differs from the resolved profile');
    return { sequence, message: decodeMessage(item) };
  }));
  const decision = verifyTrail(records, report.context, resolved.key);
  if (decision.receipt !== report.txHash) throw new Error('Resolved signature points to a different receipt');
  return { account: resolved.account, uaid, did: resolved.did, profileTopic, profile, decision };
}

async function send(client, journalPath, transaction) {
  transaction.freezeWith(client);
  let txId = transaction.transactionId.toString();
  let fresh = false;
  try {
    writeFileSync(journalPath, txId, { flag: 'wx', mode: 0o600, flush: true });
    fresh = true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    txId = readFileSync(journalPath, 'utf8');
  }
  if (fresh) await transaction.execute(client);
  else {
    const receipt = await historicalProvisionReceipt(txId, client.operatorAccountId.toString(), transaction);
    if (receipt) return receipt;
  }
  return new TransactionReceiptQuery().setTransactionId(txId).execute(client);
}

async function publish(path, report) {
  const accountId = report.context.signer;
  const key = PrivateKey.fromStringECDSA(process.env.MAKERMIND_EXECUTOR_KEY ?? '');
  const rawKey = key.publicKey.toStringRaw();
  const uaid = executorUaid(accountId, rawKey);
  const account = await mirror(`accounts/${accountId}`);
  if (account.key?.key !== rawKey) throw new Error('Key does not belong to the testnet decision signer');
  if (account.memo) {
    if (!PROFILE_MEMO.test(account.memo)) throw new Error('Preserving the existing account memo');
    return verify(uaid, report);
  }

  const { memo, chunk } = profileChunk({ version: '1.0', type: 1, display_name: 'MakerMind Testnet Executor',
    uaid, aiAgent: { type: 0, capabilities: [10, 17], model: 'makermind-replay-v1', creator: 'MakerMind' },
    properties: { decisionTopic: report.topic, decisionTx: report.txHash } });
  const client = Client.forTestnet().setOperator(accountId, key).setRequestTimeout(30_000).setMaxAttempts(3);
  const fee = new Hbar(2);
  try {
    const { topicId } = await send(client, `${path}.topic`, new TopicCreateTransaction()
      .setTopicMemo(memo).setSubmitKey(key.publicKey).setMaxTransactionFee(fee));
    await send(client, `${path}.message`, new TopicMessageSubmitTransaction().setTopicId(topicId).setMaxChunks(1)
      .setMessage(canonical(chunk)).setMaxTransactionFee(fee));
    await send(client, `${path}.memo`, new AccountUpdateTransaction().setAccountId(accountId)
      .setAccountMemo(`hcs-11:hcs://1/${topicId}`).setMaxTransactionFee(fee));
    for (let attempt = 0; attempt < 12; attempt++) {
      const latest = await mirror(`accounts/${accountId}`);
      if (latest.memo === `hcs-11:hcs://1/${topicId}`) return verify(uaid, report);
      await new Promise((resolve) => setTimeout(resolve, 1100));
    }
    throw new Error('Published memo is awaiting indexing. Run publish again with the same journal.');
  } finally {
    client.close();
  }
}

// The registered HCS-10 connections. MAKERMIND_HCS_CONNECTION names one file; otherwise the account picks the fixture.
function agentConnection(account) {
  const read = (file) => JSON.parse(readFileSync(file, 'utf8')).coordination;
  if (process.env.MAKERMIND_HCS_CONNECTION) return read(process.env.MAKERMIND_HCS_CONNECTION);
  const known = ['hedera-coordination-veto.json', 'hedera-agent-identities.json']
    .map((name) => read(new URL(`./fixtures/${name}`, import.meta.url)));
  return known.find((connection) => [connection.analyst, connection.risk].includes(account)) ?? known[0];
}

// Checks an Analyst or Risk Officer identity with public data only: the identifier resolves to the account's key,
// the account points to a profile only that key can write, and the account is one side of the registered HCS-10 connection.
export async function verifyAgent(uaid, registered) {
  const resolved = resolveExecutorUaid(uaid);
  const connection = registered ?? agentConnection(resolved.account);
  const role = Object.keys(AGENT_ROLES).find((name) => connection[name] === resolved.account);
  if (!role) throw new Error('UAID does not name an agent on the registered HCS-10 connection');
  await verifyConnection(connection);
  const account = await mirror(`accounts/${resolved.account}`);
  const profileTopic = PROFILE_MEMO.exec(account.memo)?.[1];
  if (!profileTopic || account.key?._type !== 'ECDSA_SECP256K1' || account.key.key !== resolved.key) {
    throw new Error('UAID does not match the agent account key or profile memo');
  }
  const [topic, messages, sent] = await Promise.all([
    mirror(`topics/${profileTopic}`), mirror(`topics/${profileTopic}/messages?limit=2&order=asc`),
    topicMessages(connection, mirror),
  ]);
  if (topic.admin_key !== null || topic.submit_key?.key !== resolved.key || messages.messages.length !== 1 ||
      messages.messages[0].payer_account_id !== resolved.account) throw new Error('Profile writer does not match the UAID key');
  const profile = decodeProfile(topic.memo, decodeMessage(messages.messages[0]));
  if (canonical(profile) !== canonical(agentProfile(role, uaid, connection))) throw new Error('Published profile does not identify this agent');
  const signed = sent.filter((message) => message.payer_account_id === resolved.account &&
    readAgentMessage(message, connection)?.type === AGENT_ROLES[role].message).map((message) => message.sequence_number);
  return { role, account: resolved.account, uaid, did: resolved.did, profileTopic, profile,
    connectionTopic: connection.topic, signedMessages: signed };
}

async function publishAgent(role, path, connection = agentConnection(), roleKey) {
  const agent = AGENT_ROLES[role];
  if (!agent) throw new Error('Choose the analyst or the risk agent');
  const accountId = connection[role];
  const key = roleKey ?? PrivateKey.fromStringECDSA(process.env[agent.key] ?? '');
  const rawKey = key.publicKey.toStringRaw();
  const uaid = agentUaid(accountId, rawKey);
  const account = await mirror(`accounts/${accountId}`);
  if (account.key?.key !== rawKey) throw new Error(`${agent.key} does not belong to the registered ${role} account`);
  if (account.memo) {
    if (!PROFILE_MEMO.test(account.memo)) throw new Error('Preserving the existing account memo');
    return verifyAgent(uaid, connection);
  }
  await verifyConnection(connection);
  const { memo, chunk } = profileChunk(agentProfile(role, uaid, connection));
  const client = Client.forTestnet().setOperator(accountId, key).setRequestTimeout(30_000).setMaxAttempts(3);
  const fee = new Hbar(2);
  try {
    const { topicId } = await send(client, `${path}.${role}.topic`, new TopicCreateTransaction()
      .setTopicMemo(memo).setSubmitKey(key.publicKey).setMaxTransactionFee(fee));
    await send(client, `${path}.${role}.message`, new TopicMessageSubmitTransaction().setTopicId(topicId).setMaxChunks(1)
      .setMessage(canonical(chunk)).setMaxTransactionFee(fee));
    await send(client, `${path}.${role}.memo`, new AccountUpdateTransaction().setAccountId(accountId)
      .setAccountMemo(`hcs-11:hcs://1/${topicId}`).setMaxTransactionFee(fee));
    for (let attempt = 0; attempt < 12; attempt++) {
      const latest = await mirror(`accounts/${accountId}`);
      if (latest.memo === `hcs-11:hcs://1/${topicId}`) return verifyAgent(uaid, connection);
      await new Promise((resolve) => setTimeout(resolve, 1100));
    }
    throw new Error('Published memo is awaiting indexing. Run publish-agent again with the same journal.');
  } finally {
    client.close();
  }
}

// Check both registered actors before charging either one. Completed profiles
// can be read again from a public connection manifest without the role keys.
export async function provisionDeskProfiles(prefix, manifest, {
  checkConnection = verifyConnection, accountRead = mirror, verify = verifyAgent, publish = publishAgent,
} = {}) {
  const { coordination } = manifest;
  await checkConnection(coordination);
  const roles = Object.keys(AGENT_ROLES);
  const agents = await Promise.all(roles.map(async role => {
    const id = coordination[role];
    const account = await accountRead('accounts/' + id);
    if (account?.account !== id || account.deleted !== false || account.key?._type !== 'ECDSA_SECP256K1') {
      throw new Error('Missing active testnet account for the ' + role);
    }
    const uaid = agentUaid(id, account.key.key);
    if (account.memo) {
      if (!PROFILE_MEMO.test(account.memo)) throw new Error('Preserving the existing ' + role + ' account memo');
      return { role, verified: await verify(uaid, coordination) };
    }
    let key;
    try {
      const raw = JSON.parse(readFileSync(prefix + '.' + role + '-secret.json', 'utf8'));
      if (typeof raw !== 'string' || !/^[0-9a-f]{64}$/i.test(raw)) throw new Error();
      key = PrivateKey.fromStringECDSA(raw);
    } catch {
      throw new Error('A private provisioning journal is required for the ' + role + ' role');
    }
    if (key.publicKey.toStringRaw() !== account.key.key) throw new Error('Provisioning key differs from the registered ' + role);
    return { role, key };
  }));
  const profiles = {};
  for (const { role, verified, key } of agents) {
    const result = verified ?? await publish(role, prefix + '.profile', coordination, key);
    profiles[role] = { account: result.account, uaid: result.uaid, profileTopic: result.profileTopic };
  }
  return { network: manifest.network, owner: manifest.owner, vault: manifest.vault, connectionTopic: coordination.topic, profiles };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, argument, journal] = process.argv;
  try {
    if (mode === 'publish-agent' && argument && journal) {
      console.log(JSON.stringify(await publishAgent(argument, journal), null, 2));
    } else if (mode === 'verify-agent' && argument) {
      console.log(JSON.stringify(await verifyAgent(argument), null, 2));
    } else {
      if (!argument || !['publish', 'verify'].includes(mode)) {
        throw new Error('Use testnet-identity.mjs publish <local-journal-prefix> | verify <uaid> | publish-agent <analyst|risk> <local-journal-prefix> | verify-agent <uaid>');
      }
      const report = JSON.parse(readFileSync(new URL('./fixtures/hedera-decision-run.json.result.json', import.meta.url), 'utf8'));
      console.log(JSON.stringify(await (mode === 'publish' ? publish(argument, report) : verify(argument, report)), null, 2));
    }
  } catch (error) {
    console.error(error.status?.toString() ?? error.message);
    process.exitCode = 1;
  }
}
