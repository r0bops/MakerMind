import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrivateKey, TopicMessageSubmitTransaction, Transaction } from '@hiero-ledger/sdk';
import { canonical, sha256, signRecord } from '../trail.mjs';
import { prepareVenueShiftAudit, verifyVenueShiftAudit } from '../venue-shift-audit.mjs';

function fixture() {
  const key = PrivateKey.generateECDSA();
  const submitKey = { _type: 'ECDSA_SECP256K1', key: key.publicKey.toStringRaw() };
  const payer = '0.0.11719995';
  const topic = '0.0.11720113';
  const source = { network: 'hedera:testnet', vault: '0.0.11721019', serial: '493', topic, sequence: '10',
    transactionHash: '0x' + '1'.repeat(64) };
  const destination = { execution: 'public-testnet', chainId: 46630n, tokenId: 19877n,
    hash: '0x' + '2'.repeat(64), blockHash: '0x' + '3'.repeat(64) };
  const evidenceHash = sha256({ source, destination });
  const hcs = { type: 'VenueShift', version: 1, sourceTopic: topic, sourceSequence: '10', sourceTx: source.transactionHash,
    destinationChainId: 46630, destinationTx: destination.hash, destinationBlock: destination.blockHash, destinationPosition: '19877', evidenceHash };
  const sourceMessage = signRecord({ network: source.network, vault: source.vault, signer: payer }, 'EXEC_RECEIPT', {
    txHash: source.transactionHash, serial: source.serial, status: 'SUCCESS',
  }, key);
  const publishRow = (sequence, record) => ({ topic_id: topic, payer_account_id: payer, sequence_number: sequence,
    consensus_timestamp: '1796362640.816588808', message: Buffer.from(canonical(record)).toString('base64') });
  const rows = new Map([
    [`topics/${topic}`, { topic_id: topic, deleted: false, submit_key: submitKey, custom_fees: { fixed_fees: [] } }],
    [`accounts/${payer}`, { account: payer, deleted: false, key: submitKey }],
    [`topics/${topic}/messages/10`, publishRow(10, sourceMessage)],
    [`topics/${topic}/messages/11`, publishRow(11, hcs)],
  ]);
  const query = async (path) => {
    assert(rows.has(path), 'Unexpected Mirror request ' + path);
    return rows.get(path);
  };
  return { evidence: { source, destination, evidenceHash, hcs }, query, rows, payer, topic };
}

test('prepares an unsigned topic transaction bound to both receipts and the source payer', async () => {
  const { evidence, query, payer, topic } = fixture();
  const draft = await prepareVenueShiftAudit(evidence, { query });
  const tx = Transaction.fromBytes(Buffer.from(draft.unsignedTransaction, 'base64'));
  assert(tx instanceof TopicMessageSubmitTransaction);
  assert.equal(tx.transactionId.toString(), draft.transactionId);
  assert.equal(tx.transactionId.accountId.toString(), payer);
  assert.equal(tx.topicId.toString(), topic);
  assert.equal(Buffer.from(tx.message).toString(), canonical(evidence.hcs));
  assert.equal(tx.maxTransactionFee.toTinybars().toString(), '100000000');
  assert.equal(tx.transactionValidDuration, draft.validForSeconds);
});

test('verifies a later message only when its payer and entire public settlement record match', async () => {
  const { evidence, query, rows, topic } = fixture();
  const link = await verifyVenueShiftAudit(evidence, '11', { query });
  assert.equal(link.destinationTx, evidence.destination.hash);
  assert.equal(link.messageUrl, `https://testnet.mirrornode.hedera.com/api/v1/topics/${topic}/messages/11`);
  await assert.rejects(verifyVenueShiftAudit(evidence, '10', { query }), /after the source reduction/);
  const correct = rows.get(`topics/${topic}/messages/11`);
  rows.set(`topics/${topic}/messages/11`, { ...correct, payer_account_id: '0.0.123' });
  await assert.rejects(verifyVenueShiftAudit(evidence, '11', { query }), /does not match/);
  rows.set(`topics/${topic}/messages/11`, { ...correct, message: Buffer.from(canonical({
    ...evidence.hcs, destinationTx: evidence.source.transactionHash,
  })).toString('base64') });
  await assert.rejects(verifyVenueShiftAudit(evidence, '11', { query }), /does not match/);
});

test('rejects local forks, a changed payload, and a payer with a different signing key', async () => {
  const { evidence, query, rows, payer } = fixture();
  await assert.rejects(prepareVenueShiftAudit({
    ...evidence, destination: { ...evidence.destination, execution: 'local-fork' },
  }, { query }), /reconciled public/);
  await assert.rejects(prepareVenueShiftAudit({
    ...evidence, hcs: { ...evidence.hcs, destinationPosition: '1' },
  }, { query }), /differs from the verified/);
  rows.get(`accounts/${payer}`).key = { _type: 'ECDSA_SECP256K1', key: PrivateKey.generateECDSA().publicKey.toStringRaw() };
  await assert.rejects(prepareVenueShiftAudit(evidence, { query }), /must control the topic submit key/);
});
