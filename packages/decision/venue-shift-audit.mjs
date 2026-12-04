import { Client, Hbar, PublicKey, TopicMessageSubmitTransaction, TransactionId } from '@hiero-ledger/sdk';
import { canonical, hasRecordSignature, sha256 } from './trail.mjs';
import { robinhoodPool } from './uniswap-v4-position.mjs';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const ACCOUNT = /^0\.0\.[1-9]\d*$/;
const SEQUENCE = /^[1-9]\d*$/;
const HASH = /^0x[a-f0-9]{64}$/;
const NETWORK = 'hedera:testnet';
const assert = (condition, message) => { if (!condition) throw new Error(message); };

async function queryMirror(path) {
  const response = await fetch(`${MIRROR}/${path}`, { redirect: 'error', signal: AbortSignal.timeout(12_000) });
  assert(response.ok, `Hedera Mirror Node returned HTTP ${response.status} for ${path}`);
  return response.json();
}

async function auditBinding({ source, destination, evidenceHash, hcs }, query) {
  assert(source?.network === NETWORK && destination?.execution === 'public-testnet' &&
    String(destination.chainId) === String(robinhoodPool.chainId) && hcs &&
    ACCOUNT.test(source.topic) && SEQUENCE.test(source.sequence) && HASH.test(source.transactionHash) &&
    HASH.test(destination.hash) && HASH.test(destination.blockHash) && SEQUENCE.test(destination.tokenId),
  'A reconciled public Hedera to Robinhood venue shift is required');
  const digest = sha256({ source, destination });
  const expected = { type: 'VenueShift', version: 1, sourceTx: source.transactionHash, sourceTopic: source.topic,
    sourceSequence: source.sequence, destinationChainId: Number(robinhoodPool.chainId), destinationTx: destination.hash,
    destinationBlock: destination.blockHash, destinationPosition: destination.tokenId.toString(), evidenceHash: digest };
  const message = canonical(expected);
  assert(evidenceHash === digest && canonical(hcs) === message && Buffer.byteLength(message) <= 1024,
    'The HCS payload differs from the verified venue shift');

  const sourcePath = `topics/${source.topic}/messages/${source.sequence}`;
  const [topic, receipt] = await Promise.all([query(`topics/${source.topic}`), query(sourcePath)]);
  const payer = receipt?.payer_account_id;
  assert(topic?.topic_id === source.topic && !topic.deleted && topic.submit_key?._type === 'ECDSA_SECP256K1' &&
    receipt?.topic_id === source.topic && String(receipt.sequence_number) === String(source.sequence) &&
    ACCOUNT.test(payer) && typeof receipt.message === 'string', 'The source HCS receipt or topic is unavailable');
  const sourceRecord = JSON.parse(Buffer.from(receipt.message, 'base64').toString('utf8'));
  const submitPublicKey = topic.submit_key.key;
  assert(sourceRecord?.type === 'EXEC_RECEIPT' && sourceRecord.network === NETWORK && sourceRecord.signer === payer &&
    sourceRecord.vault === source.vault && sourceRecord.payload?.txHash === source.transactionHash &&
    sourceRecord.payload?.serial === source.serial && sourceRecord.payload?.status === 'SUCCESS' &&
    hasRecordSignature(sourceRecord, PublicKey.fromStringECDSA(submitPublicKey)), 'The source HCS receipt does not match the verified reduction');
  return { topic, payer, submitPublicKey, message, sourceMessageUrl: `${MIRROR}/${sourcePath}` };
}

export async function prepareVenueShiftAudit(evidence, { query = queryMirror } = {}) {
  const { topic, payer, submitPublicKey, message, sourceMessageUrl } = await auditBinding(evidence, query);
  const account = await query(`accounts/${payer}`);
  assert(account?.account === payer && !account.deleted && account.key?._type === 'ECDSA_SECP256K1' &&
    account.key.key === submitPublicKey && topic.custom_fees?.fixed_fees?.length !== undefined &&
    topic.custom_fees.fixed_fees.length === 0, 'The source payer must control the topic submit key and the topic must have no custom fees');

  const client = Client.forTestnet();
  try {
    const transaction = new TopicMessageSubmitTransaction().setTopicId(topic.topic_id).setMessage(message)
      .setMaxChunks(1).setMaxTransactionFee(new Hbar(1)).setTransactionId(TransactionId.generate(payer))
      .setRegenerateTransactionId(false).freezeWith(client);
    return { network: NETWORK, topic: topic.topic_id, payer, submitPublicKey, message, sourceMessageUrl,
      transactionId: transaction.transactionId.toString(), validForSeconds: transaction.transactionValidDuration,
      unsignedTransaction: Buffer.from(transaction.toBytes()).toString('base64') };
  } finally {
    client.close();
  }
}

export async function verifyVenueShiftAudit(evidence, sequence, { query = queryMirror } = {}) {
  assert(SEQUENCE.test(sequence) && BigInt(sequence) > BigInt(evidence.source?.sequence ?? 0),
    'Supply the HCS sequence after the source reduction receipt');
  const { topic, payer, message, sourceMessageUrl } = await auditBinding(evidence, query);
  const path = `topics/${topic.topic_id}/messages/${sequence}`;
  const receipt = await query(path);
  assert(receipt?.topic_id === topic.topic_id && String(receipt.sequence_number) === String(sequence) &&
    receipt.payer_account_id === payer && typeof receipt.message === 'string' &&
    Buffer.from(receipt.message, 'base64').equals(Buffer.from(message)), 'The published HCS record does not match the current venue shift');
  return { verified: true, topic: topic.topic_id, sequence: String(sequence), payer,
    consensusTimestamp: receipt.consensus_timestamp, messageUrl: `${MIRROR}/${path}`, sourceMessageUrl,
    sourceTx: evidence.hcs.sourceTx, destinationTx: evidence.hcs.destinationTx, evidenceHash: evidence.evidenceHash };
}
