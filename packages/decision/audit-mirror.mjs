import { PublicKey } from '@hiero-ledger/sdk';
import { hasRecordSignature, TRAIL_ORDER } from './trail.mjs';

const mirrors = {
  testnet: 'https://testnet.mirrornode.hedera.com/api/v1',
  mainnet: 'https://mainnet-public.mirrornode.hedera.com/api/v1',
};
const accountId = /^0\.0\.[1-9]\d{0,18}$/;
const digest = /^[a-f0-9]{64}$/;

export function recordMirror(network) {
  if (!Object.hasOwn(mirrors, network)) throw new Error('Choose testnet or mainnet for the audit records');
  return mirrors[network];
}

function registeredSigner(topic, executor, registration, account) {
  if (registration.topic_id !== topic || registration.deleted !== false || account.account !== executor ||
      account.deleted !== false || registration.submit_key?._type !== 'ECDSA_SECP256K1' ||
      account.key?._type !== 'ECDSA_SECP256K1' || registration.submit_key.key !== account.key.key) {
    throw new Error('The mainnet topic and executor signing key do not match');
  }
  return PublicKey.fromStringECDSA(account.key.key);
}

function signedCommitment(row, topic, executor, key) {
  if (row.topic_id !== topic || row.payer_account_id !== executor || !Number.isSafeInteger(row.sequence_number) ||
    row.sequence_number < 1 || typeof row.message !== 'string' || row.message.length > 1368) return null;
  let record;
  try { record = JSON.parse(Buffer.from(row.message, 'base64').toString('utf8')); } catch { return null; }
  if (record?.network !== 'hedera:mainnet' || record.v !== 1 || !TRAIL_ORDER.includes(record.type) ||
    record.payload?.sealed !== true || !digest.test(record.payload.commitment) || !digest.test(record.payload.cipherHash) ||
    (record.signer !== undefined && record.signer !== executor) || !hasRecordSignature(record, key)) return null;
  return record;
}

async function readMirror(mirror, path, request) {
  const response = await request(mirror + '/' + path, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`Mirror Node returned HTTP ${response.status}`);
  return response.json();
}

export async function readMainnetCommitment(topic, sequence, { expectedExecutor, mirror = recordMirror('mainnet'), request = fetch } = {}) {
  if (!accountId.test(topic) || !/^[1-9]\d*$/.test(sequence) || !Number.isSafeInteger(Number(sequence))) throw new Error('Invalid HCS address');
  const [registration, row] = await Promise.all([
    readMirror(mirror, 'topics/' + topic, request), readMirror(mirror, `topics/${topic}/messages/${sequence}`, request),
  ]);
  const executor = expectedExecutor ?? row.payer_account_id;
  if (!accountId.test(executor) || row.sequence_number !== Number(sequence) || row.payer_account_id !== executor || row.topic_id !== topic) {
    throw new Error('The requested mainnet topic, sequence or payer does not match');
  }
  const account = await readMirror(mirror, 'accounts/' + executor, request);
  const key = registeredSigner(topic, executor, registration, account);
  const record = signedCommitment(row, topic, executor, key);
  if (!record) throw new Error('Invalid signature or encrypted mainnet commitment');
  return record;
}

export async function mainnetCommitments(topic, executor, request = fetch) {
  if (!accountId.test(topic) || !accountId.test(executor)) throw new Error('Configure the mainnet audit topic and executor account IDs');
  const mirror = recordMirror('mainnet');
  const read = path => readMirror(mirror, path, request);
  const [registration, account, page] = await Promise.all([
    read('topics/' + topic), read('accounts/' + executor), read('topics/' + topic + '/messages?order=desc&limit=25'),
  ]);
  const key = registeredSigner(topic, executor, registration, account);
  const records = [];
  for (const row of page.messages) {
    const record = signedCommitment(row, topic, executor, key);
    if (!record) continue;
    records.push({ sequence: row.sequence_number, type: record.type, commitment: record.payload.commitment,
      url: mirror + '/topics/' + topic + '/messages/' + row.sequence_number });
  }
  return { records, examined: page.messages.length };
}
