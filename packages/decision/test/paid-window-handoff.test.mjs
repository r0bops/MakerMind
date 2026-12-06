import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deskActionBinding } from '../coordination.mjs';
import { assertPreparedBoundary, deskProposalPayload, prepareDeskDecision, reviewedDeskVerdict, serializeDeskHcsMessage } from '../desk-preparation.mjs';
import { buildWindowOffer, windowRiskEffect } from '../live-window-signal.mjs';
import { verifyWindowHandoff } from '../paid-window-handoff.mjs';
import { deskRiskState, deterministicDeskChecks } from '../risk-officer-review.mjs';
import { SIGNAL_BUYER, SIGNAL_MERCHANT } from '../signal-receipt.mjs';
import { decisionAt, evidenceSnapshot, snapshotFixture } from './support/snapshot-evidence.mjs';

const snapshot = evidenceSnapshot({ quote: { block: snapshotFixture.decisionBlock } });
const { decision } = prepareDeskDecision({ ...snapshotFixture, snapshot, asset: 'saucerswap', now: decisionAt });
const offer = buildWindowOffer(decision.snapshot, [1, 2].map(id => ({ id, price: '1.11', observedAt: decisionAt })), decisionAt);
const transaction = '0.0.9185802-1796346857-584932617';
const resource = '/signals/usdc-window/' + offer.digest;
const amount = '2500000';
const receipt = { transactions: [{ transaction_id: transaction, name: 'CRYPTOTRANSFER', result: 'SUCCESS', nonce: 0, scheduled: false,
  consensus_timestamp: decisionAt + '.000000001', charged_tx_fee: '100', transfers: [
    { account: SIGNAL_BUYER, amount: -2500000 }, { account: SIGNAL_MERCHANT, amount: 2500000 }] }] };
const row = { transaction_id: transaction, buyer: SIGNAL_BUYER, merchant: SIGNAL_MERCHANT, status: 'settled',
  decision_id: decision.id, resource, amount, delivered_resource: resource, delivered: true, signal_observation: {
    ...windowRiskEffect(offer.signal, decisionAt), fetchedAt: decisionAt, expiresAt: offer.signal.expiresAt, count: 2,
    snapshotDigest: decision.snapshotDigest, product: offer.signal.product } };
const services = { now: decisionAt, readPurchase: async () => row, readTransfer: async () => receipt };

test('both role messages bind the verified payment while the mapped benchmark stays advisory', async () => {
  const paidSignal = await verifyWindowHandoff(decision, offer, transaction, services);
  const paid = { ...decision, paidSignal };
  const proposal = deskProposalPayload(paid);
  const verdict = reviewedDeskVerdict(paid, 31, { status: 'VETO', model: { model: 'test-model' }, reason: 'x'.repeat(600) });
  assert.equal(proposal.payment, transaction);
  assert.equal(proposal.action, verdict.action);
  assert.notEqual(proposal.action, deskActionBinding(decision));
  assertPreparedBoundary({ decision: paid, proposal, action: proposal.action, verdict }, { now: decisionAt });
  for (const msg of [proposal, verdict]) assert.ok(Buffer.byteLength(serializeDeskHcsMessage(msg, '0.0.11720939@0.0.11720937')) <= 1024);
  assert.equal(deskRiskState({ decision: paid, proposal }).paidSignal.withSignal, 'DIVERGENT');
  assert.equal(deterministicDeskChecks({ decision: paid, proposal, now: decisionAt }).find(x => x.id === 'paid-window').pass, false);
  const prepared = { decision: paid, action: proposal.action, proposal, verdict };
  assert.throws(() => assertPreparedBoundary({ ...prepared, proposal: { ...proposal, payment: null } }, { now: decisionAt }), /payment/);
  assert.throws(() => assertPreparedBoundary({ ...prepared, verdict: { ...verdict, status: 'APPROVE' } }, { now: decisionAt }), /mapped benchmark/);
});

test('old receipts, other decisions, undelivered resources and edited observations cannot become a paid handoff', async () => {
  for (const change of [{ delivered: false }, { delivered_resource: '/other' }, { amount: '1' }, { decision_id: 'other' },
    { resource: '/other' }, { buyer: SIGNAL_MERCHANT }, { signal_observation: {} }, { status: 'signed' }]) {
    await assert.rejects(verifyWindowHandoff(decision, offer, transaction, { ...services, readPurchase: async () => ({ ...row, ...change }) }));
  }
  await assert.rejects(verifyWindowHandoff(decision, offer, transaction, { ...services, readTransfer: async () => ({ transactions: [] }) }));
  await assert.rejects(verifyWindowHandoff(decision, offer, transaction, { ...services, now: offer.signal.expiresAt }), /purchase window/);
});

test('a paid handoff uses exactly one successful parent transfer from the mirror response', async () => {
  const [parent] = receipt.transactions;
  const child = { ...parent, nonce: 1 };
  const scheduled = { ...parent, scheduled: true };
  const verify = transactions => verifyWindowHandoff(decision, offer, transaction,
    { ...services, readTransfer: async () => ({ transactions }) });
  for (const rows of [[child], [scheduled], [parent, parent]]) {
    await assert.rejects(verify(rows), /one successful, unscheduled top-level payment/);
  }
  const result = await verify([child, scheduled, parent]);
  assert.equal(result.transaction, transaction);
});
