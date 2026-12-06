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

export async function mainnetCommitments(topic, executor, request = fetch) {
  if (!accountId.test(topic) || !accountId.test(executor)) throw new Error('Configure the mainnet audit topic and executor account IDs');
  const mirror = recordMirror('mainnet');
  async function read(path) {
    const response = await request(mirror + '/' + path, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('Mainnet Mirror Node unavailable');
    return response.json();
  }
  const [registration, account, page] = await Promise.all([
    read('topics/' + topic), read('accounts/' + executor), read('topics/' + topic + '/messages?order=desc&limit=25'),
  ]);
  if (registration.topic_id !== topic || registration.deleted !== false || account.account !== executor ||
      account.deleted !== false || registration.submit_key?._type !== 'ECDSA_SECP256K1' ||
      account.key?._type !== 'ECDSA_SECP256K1' || registration.submit_key.key !== account.key.key) {
    throw new Error('The mainnet topic and executor signing key do not match');
  }
  const key = PublicKey.fromStringECDSA(account.key.key);
  const records = [];
  for (const row of page.messages) {
    if (row.topic_id !== topic || row.payer_account_id !== executor || !Number.isSafeInteger(row.sequence_number) ||
        row.sequence_number < 1 || typeof row.message !== 'string' || row.message.length > 1368) continue;
    let record;
    try { record = JSON.parse(Buffer.from(row.message, 'base64').toString('utf8')); } catch { continue; }
    if (record?.network !== 'hedera:mainnet' || record.v !== 1 || !TRAIL_ORDER.includes(record.type) ||
        record.payload?.sealed !== true || !digest.test(record.payload.commitment) || !digest.test(record.payload.cipherHash) ||
        (record.signer !== undefined && record.signer !== executor) || !hasRecordSignature(record, key)) continue;
    records.push({ sequence: row.sequence_number, type: record.type, commitment: record.payload.commitment,
      url: mirror + '/topics/' + topic + '/messages/' + row.sequence_number });
  }
  return { records, examined: page.messages.length };
}
