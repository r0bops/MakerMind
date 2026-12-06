#!/usr/bin/env node
// Publish a fresh, signed HOLD decision to the MakerMind Hedera audit topic.
// This is a read-only decision record: it contains no owner approval and no
// settlement. The restricted executor key is the topic submit key.
import { readFileSync, writeFileSync } from 'node:fs';
import { Client, Hbar, PrivateKey, TopicMessageSubmitTransaction, TransactionReceiptQuery } from '@hiero-ledger/sdk';
import { saveSealedRecord } from './record-store.mjs';
import { isDeepStrictEqual } from 'node:util';
import { scoreCandidates } from './decision-models.mjs';
import { readOnlyAuditPayload } from './read-only-audit.mjs';
import { canonical, signRecord } from './trail.mjs';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const TOPIC = '0.0.11720113';
const EXECUTOR = process.env.MAKERMIND_EXECUTOR_ID ?? '0.0.11719995';
const inputPath = process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? new URL('../../docs/evidence/live-decision-2026-12-05.json', import.meta.url).pathname;
const outPath = process.argv.find((arg) => arg.startsWith('--out='))?.slice('--out='.length)
  ?? new URL('../../docs/evidence/live-decision-hcs.json', import.meta.url).pathname;
const evidence = JSON.parse(readFileSync(inputPath, 'utf8'));
const decision = evidence.decision;
if (!decision?.decisionId) throw new Error('The input has no decision record');
if (decision.outcome !== 'HOLD') throw new Error('This publisher only records a read-only HOLD');

const scored = scoreCandidates({ ...decision.inputs, rwa: decision.gate });
const scores = rows => rows.map(({ id, score, versusHold }) => ({ id, score, versusHold }));
if (!isDeepStrictEqual(scores(scored), scores(decision.candidates)) ||
    decision.selected?.id !== 'HOLD' || decision.selected.score !== '0' || decision.selected.versusHold !== '0') {
  throw new Error('Robinhood candidate scores differ from the recorded inputs');
}

const clean = (value) => JSON.parse(JSON.stringify(value));
const models = decision.models.votes.map(({ id, choice, confidence, executeProbability }) =>
  [id, choice, Number(confidence.toFixed(2)), Number(executeProbability.toFixed(2))]);
const candidates = decision.candidates.map(({ id, eligible, reason }) => [id, eligible ? 1 : 0, reason ?? null]);
const context = {
  v: 1, network: 'hedera:testnet', decisionId: decision.decisionId, mode: 'read-only-hold',
  owner: '0.0.11720073', vault: '0.0.11721194', expiry: Math.floor(Date.parse(decision.expiresAt) / 1000),
};
const proposal = {
  action: 'HOLD', asset: decision.asset,
  reference: [decision.inputs.reference?.source, decision.inputs.reference?.mark?.priceBaseUnits,
    decision.inputs.reference?.marketObservationAt, decision.inputs.reference?.session?.state],
  quote: [decision.inputs.quote?.block?.number, decision.inputs.quote?.price,
    decision.inputs.quote?.size?.input, decision.inputs.quote?.minimumOut?.formatted],
  gate: [decision.gate?.reason, decision.gate?.divergenceBps],
  selected: decision.selected?.id, candidates, models,
  quant: [decision.quant?.version, decision.quant?.sha256, decision.quant?.commit],
  outcome: decision.outcome, reason: decision.reasonedOutcome,
};
const verdict = {
  selected: 'HOLD', verdict: decision.risk.verdict, reason: decision.risk.reason,
  checks: (decision.risk.checks ?? []).map(({ id, pass }) => ({ id, pass })),
  ownerApprovalRequired: false, settlement: 'NONE', marketSession: decision.market?.session?.state,
  gate: decision.gate?.reason,
};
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
if (topic.submit_key?.key !== key.publicKey.toStringRaw()) {
  throw new Error('The configured key is not the topic submit key');
}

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

const verified = [];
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
  verified.push({ type: item.type, sequence: item.sequence, transactionId: item.transactionId,
    payer: record.payer_account_id, consensusTimestamp: record.consensus_timestamp,
    mirror: item.mirror, hashscan: item.hashscan });
}

const output = { generatedAt: new Date().toISOString(), mode: 'signed-read-only-decision', observedAt: decision.createdAt, topic: TOPIC,
  decisionId: decision.decisionId, owner: context.owner, vault: context.vault, executor: EXECUTOR,
  outcome: decision.outcome, reason: decision.reasonedOutcome, records: verified };
writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n');
console.log(JSON.stringify(output, null, 2));
