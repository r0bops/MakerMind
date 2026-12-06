// Match an offchain x402 resource to its settled buyer reservation and public transfer.
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { liveWindowProduct, LIVE_WINDOW_PRODUCT, windowRiskEffect } from './live-window-signal.mjs';
import { SIGNAL_BUYER, SIGNAL_MERCHANT, validateSignalTransfer } from './signal-receipt.mjs';
import { canonical } from './trail.mjs';

const price = '2500000';

export async function verifyWindowHandoff(decision, offer, transaction, { readPurchase, readTransfer, now }) {
  assert.match(transaction, /^0\.0\.\d+-\d{10}-\d{9}$/);
  assert.match(decision.id, /^desk:[a-f0-9]{64}$/);
  assert.equal(decision.network, 'hedera:testnet');
  assert.equal(decision.coordination?.analyst, SIGNAL_BUYER, 'The registered Analyst must be the signal buyer');
  assert.equal(offer.snapshot.decisionId, decision.id, 'The paid window belongs to another decision');
  assert.equal(offer.snapshot.digest, decision.snapshotDigest, 'The window covers a different snapshot');
  const product = liveWindowProduct(offer);
  const [resource] = product.resources.keys();
  const [row, transfer] = await Promise.all([readPurchase(transaction), readTransfer(transaction)]);
  assert.ok(row && row.buyer === SIGNAL_BUYER && row.merchant === SIGNAL_MERCHANT && row.amount === price &&
    row.status === 'settled' && row.transaction_id === transaction && row.resource === resource &&
    row.decision_id === decision.id && row.delivered_resource === resource && row.delivered === true,
  'The settled buyer reservation and merchant delivery must bind the exact resource and decision');
  const payment = validateSignalTransfer(transfer, { transaction, buyer: SIGNAL_BUYER, merchant: SIGNAL_MERCHANT, amount: price });
  assert.match(payment.timestamp, /^\d{10}\.\d{9}$/);
  const settledAt = Number(payment.timestamp.split('.')[0]);
  product.requireCurrent(settledAt);
  const observed = windowRiskEffect(offer.signal, settledAt);
  const observation = { ...observed, fetchedAt: offer.signal.fetchedAt, expiresAt: offer.signal.expiresAt,
    count: offer.signal.trades.length, snapshotDigest: decision.snapshotDigest, product: LIVE_WINDOW_PRODUCT };
  assert.equal(canonical(row.signal_observation), canonical(observation), 'The paid observation differs from the buyer ledger');
  const checkedAt = now ?? Math.floor(Date.now() / 1000);
  assert.ok(checkedAt >= settledAt, 'The signal payment is from the future');
  product.requireCurrent(checkedAt);
  return { product: LIVE_WINDOW_PRODUCT, transaction, buyer: SIGNAL_BUYER, merchant: SIGNAL_MERCHANT, amountTinybars: price,
    consensusTimestamp: payment.timestamp, offerDigest: offer.digest, ...observation };
}

export async function readPaidWindow(decision, offer, transaction) {
  const connectionString = process.env.MAKERMIND_X402_DATABASE_URL;
  assert.ok(connectionString, 'The buyer payment ledger is required to verify a paid window');
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 2500, statement_timeout: 3000 });
  try {
    return await verifyWindowHandoff(decision, offer, transaction, {
      readPurchase: async id => (await pool.query(
        `SELECT p.buyer,p.merchant,p.amount::text,p.status,p.transaction_id,p.resource,p.decision_id,p.signal_observation,
           d.resource AS delivered_resource,(d.receipt->>'success' = 'true') AS delivered
         FROM signal_purchase p JOIN signal_delivery d USING(transaction_id) WHERE p.transaction_id=$1`, [id])).rows[0],
      readTransfer: async id => {
        const response = await fetch('https://testnet.mirrornode.hedera.com/api/v1/transactions/' + id, { signal: AbortSignal.timeout(8000) });
        assert.ok(response.ok, 'The Hedera payment receipt is unavailable');
        return response.json();
      },
    });
  } finally { await pool.end(); }
}

export async function recheckPaidWindow(prepared) {
  if (!prepared.signalOffer && !prepared.decision.paidSignal) return;
  assert.ok(prepared.signalOffer && prepared.decision.paidSignal, 'Both paid window evidence and receipt are required');
  const fresh = await readPaidWindow(prepared.decision, prepared.signalOffer, prepared.decision.paidSignal.transaction);
  assert.equal(canonical(fresh), canonical(prepared.decision.paidSignal), 'The paid window commitment changed');
}
