import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proto } from '@hiero-ledger/proto';
import { actionReference, checkCoordinatedAction, verifyConnection } from '../coordination.mjs';

const plan = { network: 'hedera:testnet', vault: '0.0.42', nonce: '4',
  terms: { serial: '488', liquidity: '101512499', amount0Min: '2984999', amount1Min: '2984999', deadline: 1000 } };
const proposal = { action: actionReference(plan), sequence: 2, expiresAt: 1000 };
const approval = { action: proposal.action, proposalSequence: 2, expiresAt: 1000, status: 'APPROVE' };

test('the executor accepts only an active approval for the exact proposal', () => {
  assert.equal(checkCoordinatedAction(plan, proposal, approval, 999), approval);
  assert.throws(() => checkCoordinatedAction(plan, proposal, undefined, 999), /No matching/);
  assert.throws(() => checkCoordinatedAction(plan, proposal, { ...approval, proposalSequence: 1 }, 999), /No matching/);
  assert.throws(() => checkCoordinatedAction(plan, proposal, approval, 1001), /expired/);
  const changed = { ...plan, terms: { ...plan.terms, liquidity: '101512500' } };
  assert.throws(() => checkCoordinatedAction(changed, proposal, approval, 999), /No matching/);
});

test('a matching veto blocks execution', () => {
  const veto = { ...approval, status: 'VETO', reason: 'MANDATE_SIZE_LIMIT' };
  assert.throws(() => checkCoordinatedAction(plan, proposal, veto, 999), /HCS-10 veto: MANDATE_SIZE_LIMIT/);
});

test('registered accounts, both inbound topics and both registration sequences must agree', async () => {
  const c = { topic: '0.0.90', analyst: '0.0.91', analystInbound: '0.0.92', risk: '0.0.93', riskInbound: '0.0.94', requestSequence: 1, confirmedSequence: 2 };
  const rows = {};
  const keys = [];
  for (const [i, role] of ['analyst', 'risk'].entries()) {
    const account = c[role], inbox = c[role + 'Inbound'];
    const key = '02' + String(i + 1).repeat(64);
    rows['accounts/' + account] = { account, deleted: false, key: { _type: 'ECDSA_SECP256K1', key } };
    rows['topics/' + inbox] = { topic_id: inbox, deleted: false, memo: 'hcs-10:0:3600:0:' + account };
    keys.push({ ECDSASecp256k1: Buffer.from(key, 'hex') });
  }
  const threshold = proto.Key.encode({ thresholdKey: { threshold: 1, keys: { keys } } }).finish();
  rows['topics/' + c.topic] = { topic_id: c.topic, deleted: false, memo: 'hcs-10:1:3600:2:' + c.riskInbound + ':1',
    submit_key: { _type: 'ProtobufEncoded', key: Buffer.from(threshold).toString('hex') } };
  const events = [{ op: 'connection_request', operator_id: c.analystInbound + '@' + c.analyst },
    { op: 'connection_created', operator_id: c.riskInbound + '@' + c.risk, connection_topic_id: c.topic, connected_account_id: c.analyst, connection_id: 1 }];
  for (const [i, event] of events.entries()) {
    rows['topics/' + c.riskInbound + '/messages/' + (i+1)] = { topic_id: c.riskInbound, sequence_number: i+1, payer_account_id: i ? c.risk : c.analyst,
      message: Buffer.from(JSON.stringify({ p: 'hcs-10', ...event })).toString('base64') };
  }
  await verifyConnection(c, async path => rows[path]);
  for (const [path, change] of [
    ['topics/' + c.analystInbound, { memo: 'hcs-10:0:3600:0:' + c.risk }], ['topics/' + c.riskInbound, { deleted: true }],
    ['accounts/' + c.analyst, { account: c.risk }], ['topics/' + c.riskInbound + '/messages/1', { sequence_number: 2 }],
    ['topics/' + c.riskInbound + '/messages/2', { topic_id: c.analystInbound }], ['topics/' + c.topic, { deleted: true }],
  ]) {
    await assert.rejects(verifyConnection(c, async key => key === path ? { ...rows[key], ...change } : rows[key]), /HCS-10/);
  }
});
