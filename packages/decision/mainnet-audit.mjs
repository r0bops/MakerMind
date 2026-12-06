// Prepare owner-reviewed Hedera mainnet HCS transactions. Submission is external.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  AccountId,
  Client,
  Hbar,
  PrivateKey,
  PublicKey,
  TopicCreateTransaction,
  TopicMessageSubmitTransaction,
  TransactionId,
} from '@hiero-ledger/sdk';
import { recordMirror } from './audit-mirror.mjs';
import { openPublishedRecord, saveSealedRecord } from './record-store.mjs';
import { canonical, sha256, signRecord } from './trail.mjs';

const accountId = /^0\.0\.[1-9]\d{0,18}$/;
async function mirror(path) {
  const response = await fetch(recordMirror('mainnet') + '/' + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  assert(response.ok, 'Mainnet mirror HTTP ' + response.status);
  return response.json();
}
async function publicKey(id, query, ecdsaOnly) {
  assert(accountId.test(id), 'Supply a mainnet account ID');
  const account = await query('accounts/' + id);
  assert(account.account === id && account.deleted === false, 'Unknown or deleted mainnet account');
  if (!ecdsaOnly && account.key?._type === 'ED25519') return PublicKey.fromStringED25519(account.key.key);
  assert(account.key?._type === 'ECDSA_SECP256K1', 'This publisher requires a single ECDSA executor key');
  return PublicKey.fromStringECDSA(account.key.key);
}
function unsigned(tx, payer) {
  const client = Client.forMainnet();
  try {
    tx.setMaxTransactionFee(new Hbar(1))
      .setTransactionId(TransactionId.generate(payer))
      .setRegenerateTransactionId(false)
      .freezeWith(client);
    return {
      network: 'hedera:mainnet',
      payer,
      maxFeeTinybars: '100000000',
      transactionId: tx.transactionId.toString(),
      validForSeconds: tx.transactionValidDuration,
      unsignedTransaction: Buffer.from(tx.toBytes()).toString('base64'),
    };
  } finally {
    client.close();
  }
}
export async function prepareAuditTopic(owner, executor, query = mirror) {
  assert(owner !== executor, 'Separate the owner and restricted executor');
  const [admin, submit] = await Promise.all([publicKey(owner, query, false), publicKey(executor, query, true)]);
  assert(!admin.equals(submit), 'Separate the owner and executor keys');
  return {
    ...unsigned(
      new TopicCreateTransaction()
        .setAdminKey(admin)
        .setSubmitKey(submit)
        .setAutoRenewAccountId(AccountId.fromString(owner)),
      owner
    ),
    executor,
  };
}
export async function prepareAuditProposal(
  report,
  { topic, executor, key, recordKey, store, backup, query = mirror, now = Date.now }
) {
  assert(accountId.test(topic) && accountId.test(executor), 'Configure the mainnet topic and executor');
  const { evidenceHash, ...content } = report;
  assert(
    report.mode === 'unsigned-rehearsal' &&
      report.rebalance?.status === 'unsigned-proposal' &&
      report.markets?.hedera?.chainId === 295 &&
      report.markets?.ethereum?.chainId === 1 &&
      sha256(content) === evidenceHash,
    'Expected a complete mainnet rebalance rehearsal'
  );
  assert(Number.isSafeInteger(report.validUntil) && report.validUntil > now() / 1000, 'Rehearsal expired');
  const [registration, registered] = await Promise.all([query('topics/' + topic), publicKey(executor, query, true)]);
  assert(
    registration.topic_id === topic &&
      registration.deleted === false &&
      registration.submit_key?._type === 'ECDSA_SECP256K1' &&
      registration.submit_key.key === registered.toStringRaw() &&
      key.publicKey.equals(registered) &&
      registration.custom_fees?.fixed_fees?.length === 0,
    'Mainnet topic, publisher or custom fees differ'
  );
  assert(store && backup && store !== backup, 'Supply separate primary and backup owner record stores');
  const message = signRecord({ network: 'hedera:mainnet', v: 1, signer: executor, topic }, 'PROPOSAL', report, key, {
    recordKey,
  });
  for (const path of [store, backup]) {
    saveSealedRecord(message, { topic }, path);
    assert(
      sha256(openPublishedRecord(message, { recordKey, path }).message.payload) === sha256(report),
      'Owner record restore failed'
    );
  }
  const [primary, copy] = [store, backup].map((path) => statSync(path));
  assert(primary.dev !== copy.dev || primary.ino !== copy.ino, 'Backup resolves to the primary owner store');
  assert(report.validUntil > now() / 1000, 'Rehearsal expired before preparation');
  return {
    ...unsigned(
      new TopicMessageSubmitTransaction().setTopicId(topic).setMaxChunks(1).setMessage(canonical(message)),
      executor
    ),
    topic,
    commitment: message.payload.commitment,
    evidenceHash,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode, first, second, ...extra] = process.argv.slice(2);
    let result;
    if (mode === 'topic' && first === '--operator' && !second) {
      const { readPilotIdentities } = await import('../../scaffold/operator-profile.mjs');
      const accounts = await readPilotIdentities();
      result = await prepareAuditTopic(accounts.ownerId, accounts.executorId);
    } else if (mode === 'topic' && first && second && !extra.length) result = await prepareAuditTopic(first, second);
    else if (mode === 'proposal' && first && !second) {
      let key;
      try {
        key = PrivateKey.fromStringECDSA(process.env.MAKERMIND_MAINNET_AUDIT_SIGNING_KEY);
      } catch {
        throw new Error('Configure the mainnet audit signing key locally');
      }
      result = await prepareAuditProposal(JSON.parse(readFileSync(first)), {
        topic: process.env.MAKERMIND_MAINNET_AUDIT_TOPIC,
        executor: process.env.MAKERMIND_MAINNET_AUDIT_EXECUTOR,
        key,
        recordKey: process.env.MAKERMIND_RECORD_KEY,
        store: process.env.MAKERMIND_RECORD_STORE,
        backup: process.env.MAKERMIND_RECORD_BACKUP,
      });
    } else throw new Error('Use mainnet:audit -- topic <owner-id> <executor-id> or proposal <rehearsal.json>');
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
