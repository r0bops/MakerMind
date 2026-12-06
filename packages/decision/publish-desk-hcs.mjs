#!/usr/bin/env node
import { recheckPaidWindow } from './paid-window-handoff.mjs';
import { readFileSync } from 'node:fs';
import { Client, Hbar, PrivateKey, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
import { readDeskCoordination } from './coordination.mjs';
import { assertExecutableDeskReference } from './desk-freshness.mjs';
import { assertPreparedBoundary, serializeDeskHcsMessage } from './desk-preparation.mjs';
import { canonical } from './trail.mjs';

const [, , role, path] = process.argv;
if (!path || !['analyst', 'risk'].includes(role)) {
  throw new Error('Use publish-desk-hcs.mjs analyst|risk <prepared.json>');
}
const prepared = JSON.parse(readFileSync(path, 'utf8'));
await recheckPaidWindow(prepared);
assertPreparedBoundary(prepared);
const connection = prepared.decision.coordination;
const payload = role === 'analyst' ? prepared.proposal : prepared.verdict;
const expectedType = role === 'analyst' ? 'PROPOSAL' : 'RISK_VERDICT';
if (payload?.type !== expectedType) throw new Error(`A prepared ${expectedType} is required`);
if (role === 'risk' && (!['APPROVE', 'VETO', 'ESCALATE'].includes(payload.status) ||
  !Number.isSafeInteger(payload.proposalSequence) || typeof payload.reason !== 'string' || !payload.reason.trim())) {
  throw new Error('The Risk Officer must supply a verdict, reason and published proposal sequence');
}
if (payload.status === 'APPROVE') assertExecutableDeskReference(prepared.decision.snapshot);
const actor = connection[role];
const message = serializeDeskHcsMessage(payload, `${connection[`${role}Inbound`]}@${actor}`);
const query = async (resource) => {
  const response = await fetch(`https://testnet.mirrornode.hedera.com/api/v1/${resource}`, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Hedera Mirror Node returned HTTP ${response.status} for ${resource}`);
  return response.json();
};
const { proposal, verdict } = await readDeskCoordination(prepared.decision, { query });
const matches = (record, expected) => record && canonical(Object.fromEntries(
  Object.keys(expected).map((field) => [field, record[field] ?? null]),
)) === canonical(expected);
if (role === 'risk' && (proposal?.sequence !== payload.proposalSequence || !matches(proposal, prepared.proposal))) {
  throw new Error('The matching Analyst proposal must be indexed before publishing the Risk Officer verdict');
}
const existing = role === 'analyst' ? proposal : verdict;
if (matches(existing, payload)) {
  console.log(JSON.stringify({ topic: connection.topic, sequence: existing.sequence, actor, existing: true }));
  process.exit(0);
}
if (existing) {
  throw new Error(`A different ${expectedType} is already published for this decision`);
}
const keyName = role === 'analyst' ? 'MAKERMIND_HCS_ANALYST_KEY' : 'MAKERMIND_HCS_RISK_KEY';
const secret = process.env[keyName];
if (!secret) throw new Error(`Set ${keyName} in the signing environment`);
const key = PrivateKey.fromStringECDSA(secret.replace(/^0x/, ''));
const account = await query(`accounts/${actor}`);
if (account.deleted || key.publicKey.toStringRaw() !== account.key?.key) {
  throw new Error('The signing key does not match the registered HCS-10 actor');
}
assertPreparedBoundary(prepared);
const client = Client.forTestnet().setOperator(actor, key).setRequestTimeout(30_000).setMaxAttempts(3);
try {
  const response = await new TopicMessageSubmitTransaction().setTopicId(connection.topic).setMaxChunks(1)
    .setMaxTransactionFee(new Hbar(2)).setTransactionMemo('hcs-10:op:6:3').setMessage(message).execute(client);
  const receipt = await response.getReceipt(client);
  console.log(JSON.stringify({ topic: connection.topic, sequence: Number(receipt.topicSequenceNumber.toString()),
    actor, transactionId: response.transactionId.toString() }));
} finally {
  client.close();
}
