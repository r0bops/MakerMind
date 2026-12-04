import { proto } from '@hiero-ledger/proto';
import { sha256 } from './trail.mjs';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const ID = /^0\.0\.\d+$/;

export function actionReference(plan) {
  return sha256({ network: plan.network, vault: plan.vault, nonce: plan.nonce, terms: plan.terms });
}

async function mirror(path) {
  const response = await fetch(`${MIRROR}/${path}`, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`HCS-10 evidence unavailable for ${path}`);
  return response.json();
}

function body(record) {
  return JSON.parse(Buffer.from(record.message, 'base64').toString('utf8'));
}

export function checkCoordinatedAction(plan, proposal, verdict, now) {
  if (!proposal || !verdict || verdict.proposalSequence !== proposal.sequence ||
      proposal.action !== actionReference(plan) || verdict.action !== proposal.action ||
      proposal.expiresAt !== plan.terms.deadline || verdict.expiresAt !== proposal.expiresAt) {
    throw new Error('No matching HCS-10 approval for the exact action');
  }
  if (verdict.status !== 'APPROVE') throw new Error(`HCS-10 veto: ${verdict.reason}`);
  if (now > proposal.expiresAt) throw new Error('HCS-10 approval expired');
  return verdict;
}

export async function readCoordination(plan, throughTimestamp) {
  const connection = plan.coordination;
  if (!connection || ![connection.topic, connection.analyst, connection.analystInbound,
    connection.risk, connection.riskInbound].every((id) => ID.test(id)) || connection.analyst === connection.risk ||
    !Number.isSafeInteger(connection.requestSequence) || !Number.isSafeInteger(connection.confirmedSequence)) {
    throw new Error('A separately keyed HCS-10 connection is required');
  }

  const [topic, analyst, risk, inbound, request, confirmation] = await Promise.all([
    mirror(`topics/${connection.topic}`), mirror(`accounts/${connection.analyst}`), mirror(`accounts/${connection.risk}`),
    mirror(`topics/${connection.riskInbound}`), mirror(`topics/${connection.riskInbound}/messages/${connection.requestSequence}`),
    mirror(`topics/${connection.riskInbound}/messages/${connection.confirmedSequence}`),
  ]);
  const analystId = `${connection.analystInbound}@${connection.analyst}`;
  const riskId = `${connection.riskInbound}@${connection.risk}`;
  const requestBody = body(request);
  const confirmed = body(confirmation);
  if (requestBody.p !== 'hcs-10' || requestBody.op !== 'connection_request' || requestBody.operator_id !== analystId ||
      request.payer_account_id !== connection.analyst || !inbound.memo?.startsWith('hcs-10:0:') ||
      !topic.memo?.endsWith(`:2:${connection.riskInbound}:${connection.requestSequence}`) ||
      !topic.memo?.startsWith('hcs-10:1:') || topic.submit_key?._type !== 'ProtobufEncoded' ||
      confirmed.p !== 'hcs-10' || confirmed.op !== 'connection_created' || confirmed.operator_id !== riskId ||
      confirmation.payer_account_id !== connection.risk || confirmed.connection_topic_id !== connection.topic ||
      confirmed.connected_account_id !== connection.analyst || confirmed.connection_id !== connection.requestSequence) {
    throw new Error('HCS-10 connection does not match the registered request');
  }
  const threshold = proto.Key.decode(Buffer.from(topic.submit_key.key, 'hex')).thresholdKey;
  const writers = threshold?.keys?.keys?.map((key) => Buffer.from(key.ECDSASecp256k1 ?? []).toString('hex')) ?? [];
  const actorKeys = [analyst.key?.key, risk.key?.key];
  if (threshold?.threshold !== 1 || new Set(actorKeys).size !== 2 || writers.length !== 2 ||
      !actorKeys.every((key) => writers.includes(key))) throw new Error('HCS-10 submit key does not match the two agents');

  const messages = [];
  let firstSequence = 1;
  for (;;) {
    const listing = await mirror(`topics/${connection.topic}/messages?limit=100&order=asc&sequencenumber=gte:${firstSequence}`);
    messages.push(...listing.messages);
    if (!listing.links?.next) break;
    firstSequence = listing.messages.at(-1).sequence_number + 1;
  }
  let proposal;
  let verdict;
  const action = actionReference(plan);
  for (const message of messages) {
    if (throughTimestamp && message.consensus_timestamp > throughTimestamp) break;
    const item = body(message);
    if (item.p !== 'hcs-10' || item.op !== 'message') continue;
    let data;
    try { data = JSON.parse(item.data); } catch { continue; }
    if (data?.action !== action) continue;
    if (data.type === 'PROPOSAL' && item.operator_id === analystId && message.payer_account_id === connection.analyst) {
      proposal = { ...data, sequence: message.sequence_number };
      verdict = undefined;
    }
    if (data.type === 'RISK_VERDICT' && proposal?.sequence === data.proposalSequence && item.operator_id === riskId &&
        message.payer_account_id === connection.risk) verdict = { ...data, sequence: message.sequence_number };
  }
  return { proposal, verdict, topic: connection.topic };
}
