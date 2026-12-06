#!/usr/bin/env node
// Publish the fresh Hedera #530 decision (HOLD or ESCALATE) to the MakerMind
// audit topic. The restricted executor signs the messages; no owner approval or
// settlement is claimed.
import { readFileSync, writeFileSync } from 'node:fs';
import { Client, Hbar, PrivateKey, TopicMessageSubmitTransaction, TransactionReceiptQuery } from '@hiero-ledger/sdk';
import { saveSealedRecord } from './record-store.mjs';
import { verifyHederaScoreRecord } from './hedera-score-record.mjs';
import { readOnlyAuditPayload } from './read-only-audit.mjs';
import { canonical, signRecord } from './trail.mjs';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const TOPIC = '0.0.11720113';
const EXECUTOR = process.env.MAKERMIND_EXECUTOR_ID ?? '0.0.11719995';
const inputPath = process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? new URL('../../docs/evidence/hedera-fresh-decision-2026-12-05.json', import.meta.url).pathname;
const outPath = process.argv.find((arg) => arg.startsWith('--out='))?.slice('--out='.length)
  ?? new URL('../../docs/evidence/hedera-decision-hcs-2026-12-05.json', import.meta.url).pathname;
const decision = JSON.parse(readFileSync(inputPath, 'utf8'));
if (!decision.decisionId || !['HOLD', 'ESCALATE'].includes(decision.outcome)) {
  throw new Error('The input must be a read-only HOLD or ESCALATE decision');
}
const check = verifyHederaScoreRecord(decision);
if (!check.verified) throw new Error(check.failures.join('; '));
const clean = (value) => JSON.parse(JSON.stringify(value));
const context = {
  v: 1, network: 'hedera:testnet', decisionId: decision.decisionId, mode: decision.outcome === 'HOLD' ? 'read-only-hold' : 'read-only-escalate',
  owner: decision.vault?.owner ?? '0.0.11720073', vault: decision.vault?.id ?? '0.0.11721194',
  expiry: Math.floor(Date.parse(decision.capturedAt) / 1000) + 600,
};
const proposal = clean({
  action: decision.outcome, asset: 'mmrUSDC/mmrUSD', serial: decision.position?.serial,
  market: [decision.market?.id, decision.market?.digest],
  reference: [decision.reference?.source, decision.reference?.price, decision.reference?.observedAt],
  pool: [decision.pool?.price, decision.pool?.divergenceBps, decision.block?.number],
  rejected: (decision.rejected ?? []).map(({ id, score }) => [id, score]),
  models: decision.models.votes.map(({ id, choice, confidence, executeProbability }) =>
    [id, choice, Number(confidence.toFixed(2)), Number(executeProbability.toFixed(2))]),
  quant: [decision.quant?.version, decision.quant?.sha256, decision.quant?.commit],
  outcome: decision.outcome, reason: decision.reasonedOutcome,
});
const verdict = clean({
  selected: decision.outcome, verdict: decision.risk?.verdict, reason: decision.risk?.reason,
  qualification: [decision.qualification?.status, decision.qualification?.reason,
    decision.qualification?.executionReason],
  ownerApprovalRequired: false, settlement: 'NONE', heartbeat: 'INACTIVE',
});
const messages = [['PROPOSAL', clean(proposal)], ['RISK_VERDICT', clean(verdict)]]
  .map(([type, payload]) => [type, readOnlyAuditPayload(decision, context, type, payload)]);
if (process.argv.includes('--check')) {
  console.log(JSON.stringify({ topic: TOPIC, decisionId: decision.decisionId, messages }, null, 2));
  process.exit(0);
}

const keyText = process.env.MAKERMIND_EXECUTOR_KEY;
if (!keyText) throw new Error('Set MAKERMIND_EXECUTOR_KEY to the restricted executor key');
const key = PrivateKey.fromStringECDSA(keyText);
const topic = await fetch(`${MIRROR}/topics/${TOPIC}`, { signal: AbortSignal.timeout(10_000) }).then((response) => {
  if (!response.ok) throw new Error(`Mirror Node returned HTTP ${response.status} for the topic`);
  return response.json();
});
if (topic.submit_key?.key !== key.publicKey.toStringRaw()) throw new Error('The configured key is not the topic submit key');

const client = Client.forTestnet().setOperator(EXECUTOR, key).setRequestTimeout(30_000).setMaxAttempts(3);
const submitted = [];
try {
  for (const [type, payload] of messages) {
    const signed = signRecord(context, type, payload, key);
    const tx = new TopicMessageSubmitTransaction().setTopicId(TOPIC).setMaxChunks(1)
      .setMaxTransactionFee(new Hbar(1)).setMessage(canonical(signed)).freezeWith(client);
    saveSealedRecord(signed, { topic: TOPIC });
    const response = await tx.execute(client);
    const receipt = await new TransactionReceiptQuery().setTransactionId(response.transactionId).execute(client);
    const sequence = receipt.topicSequenceNumber.toString();
    const transactionId = response.transactionId.toString();
    const nativeId = transactionId.replace('@', '-').replace(/^(\d+\.\d+\.\d+)-(\d+)\.(\d+)$/, '$1-$2-$3');
    submitted.push({ type, sequence, transactionId,
      hashscan: `https://hashscan.io/testnet/transaction/${nativeId}`,
      mirror: `${MIRROR}/topics/${TOPIC}/messages/${sequence}`, signed });
    console.log(`${type} sequence ${sequence}`);
  }
} finally {
  client.close();
}
const records = [];
for (const item of submitted) {
  let record;
  for (let attempt = 0; attempt < 12; attempt++) {
    const response = await fetch(item.mirror, { signal: AbortSignal.timeout(10_000) });
    if (response.ok) { record = await response.json(); break; }
    await new Promise((resolve) => setTimeout(resolve, 1_100));
  }
  if (!record) throw new Error(`Mirror Node did not index sequence ${item.sequence}`);
  const body = JSON.parse(Buffer.from(record.message, 'base64').toString('utf8'));
  if (record.payer_account_id !== EXECUTOR || canonical(body) !== canonical(item.signed)) {
    throw new Error(`Sequence ${item.sequence} does not match the submitted record`);
  }
  const { signed, ...receipt } = item;
  records.push({ ...receipt, payer: record.payer_account_id, consensusTimestamp: record.consensus_timestamp });
}
const output = { generatedAt: new Date().toISOString(), mode: 'signed-read-only-decision', observedAt: decision.capturedAt, topic: TOPIC,
  decisionId: decision.decisionId, outcome: decision.outcome, owner: context.owner, vault: context.vault,
  executor: EXECUTOR, reason: decision.reasonedOutcome, records };
writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n');
console.log(JSON.stringify(output, null, 2));
