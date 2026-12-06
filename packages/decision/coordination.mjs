import { proto } from '@hiero-ledger/proto';
import { deskExpiryIso } from './desk-expiry.mjs';
import { sha256 } from './trail.mjs';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const ID = /^0\.0\.\d+$/;

export function actionReference(plan) {
  return sha256({ network: plan.network, vault: plan.vault, nonce: plan.nonce, terms: plan.terms });
}

// The live executor binds the decision ID, candidate, calldata, score
// fingerprint, snapshot digest and exact terms into one reference. This is a
// new version so existing HCS-10 records remain verifiable with
// actionReference().
export function deskActionBinding(decision) {
  return sha256({
    v: 2,
    ...(decision.paidSignal ? { paidSignal: sha256(decision.paidSignal) } : {}),
    decisionId: decision.id,
    owner: decision.owner,
    vault: decision.vault,
    network: decision.network,
    nonce: String(decision.terms?.nonce),
    terms: decision.terms,
    candidate: decision.candidate?.id ?? decision.proposal?.candidate?.id ?? null,
    calldata: (decision.candidate?.calldata ?? decision.proposal?.calldata ?? '').toLowerCase() || null,
    quant: decision.quant?.sha256 ?? decision.proposal?.quant?.sha256 ?? null,
    evidenceDigest: decision.snapshotDigest ?? decision.snapshot?.digest ?? null,
    expiresAt: deskExpiryIso(decision.expiresAt ?? decision.proposal?.expiresAt),
  });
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

export async function verifyConnection(connection, query = mirror) {
  if (!connection || ![connection.topic, connection.analyst, connection.analystInbound,
    connection.risk, connection.riskInbound].every((id) => ID.test(id)) || connection.analyst === connection.risk ||
    !Number.isSafeInteger(connection.requestSequence) || !Number.isSafeInteger(connection.confirmedSequence)) {
    throw new Error('A separately keyed HCS-10 connection is required');
  }

  const [topic, analyst, risk, inbound, request, confirmation] = await Promise.all([
    query(`topics/${connection.topic}`), query(`accounts/${connection.analyst}`), query(`accounts/${connection.risk}`),
    query(`topics/${connection.riskInbound}`), query(`topics/${connection.riskInbound}/messages/${connection.requestSequence}`),
    query(`topics/${connection.riskInbound}/messages/${connection.confirmedSequence}`),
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
}

export function readAgentMessage(message, connection) {
  let item;
  try { item = body(message); } catch { return; }
  if (item?.p !== 'hcs-10' || item.op !== 'message') return;
  let data;
  try { data = JSON.parse(item.data); } catch { return; }
  if (data?.type === 'PROPOSAL' && item.operator_id === `${connection.analystInbound}@${connection.analyst}` &&
      message.payer_account_id === connection.analyst) return data;
  if (data?.type === 'RISK_VERDICT' && item.operator_id === `${connection.riskInbound}@${connection.risk}` &&
      message.payer_account_id === connection.risk) return data;
}

export async function topicMessages(connection, query = mirror, throughTimestamp) {
  const messages = [];
  let firstSequence = 1;
  for (;;) {
    const listing = await query(`topics/${connection.topic}/messages?limit=100&order=asc&sequencenumber=gte:${firstSequence}`);
    messages.push(...listing.messages);
    if (!listing.links?.next) break;
    const lastSequence = listing.messages.at(-1)?.sequence_number;
    if (!Number.isSafeInteger(lastSequence) || lastSequence < firstSequence) {
      throw new Error('Mirror Node pagination did not advance the topic sequence');
    }
    firstSequence = lastSequence + 1;
  }
  return messages.filter((message) => !throughTimestamp || message.consensus_timestamp <= throughTimestamp);
}

export async function readCoordination(plan, throughTimestamp, query = mirror) {
  const connection = plan.coordination;
  await verifyConnection(connection, query);
  const messages = await topicMessages(connection, query, throughTimestamp);
  let proposal;
  let verdict;
  const action = actionReference(plan);
  for (const message of messages) {
    const data = readAgentMessage(message, connection);
    if (data?.action !== action) continue;
    if (data.type === 'PROPOSAL') {
      proposal = { ...data, sequence: message.sequence_number };
      verdict = undefined;
    }
    if (data.type === 'RISK_VERDICT' && proposal?.sequence === data.proposalSequence) verdict = { ...data, sequence: message.sequence_number };
  }
  return { proposal, verdict, topic: connection.topic };
}

// Read the Analyst proposal and Risk Officer verdict for one immutable desk
// decision. Both messages must name the same decision ID and the same v2 action
// binding. The actor is attached from the registered connection, not from the
// message body, so a substituted operator ID cannot pass.
export async function readDeskCoordination(decision, { query = mirror, throughTimestamp } = {}) {
  const connection = decision?.coordination ?? decision?.proposal?.coordination;
  if (!connection) throw new Error('No HCS-10 coordination record is bound to this decision');
  await verifyConnection(connection, query);
  const messages = await topicMessages(connection, query, throughTimestamp);
  const action = deskActionBinding(decision);
  let proposal;
  let verdict;
  for (const message of messages) {
    const data = readAgentMessage(message, connection);
    if (!data || data.decisionId !== decision.id || data.action !== action) continue;
    if (data.type === 'PROPOSAL') {
      proposal = { ...data, sequence: message.sequence_number,
        actor: message.payer_account_id === connection.analyst ? connection.analyst : null };
      verdict = undefined;
    }
    if (data.type === 'RISK_VERDICT' && proposal?.sequence === data.proposalSequence) {
      verdict = { ...data, sequence: message.sequence_number,
        actor: message.payer_account_id === connection.risk ? connection.risk : null };
    }
  }
  return { proposal, verdict, topic: connection.topic, connection };
}
