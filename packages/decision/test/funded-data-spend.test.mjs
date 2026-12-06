import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFundedDesk } from '../funded-desk.mjs';
import { measurePositionDataSpend } from '../funded-data-spend.mjs';
import { SIGNAL_BUYER, SIGNAL_MERCHANT } from '../signal-receipt.mjs';
import { evidenceSnapshot, snapshotFixture } from './support/snapshot-evidence.mjs';

const decisionId = 'desk:' + 'c'.repeat(64);
const market = snapshotFixture.market;
const snapshot = { ...evidenceSnapshot(), decisionId };
const at = '1796355999.000000001';
const pos = { vault: snapshot.vault, nft: snapshot.custody.nft, serial: snapshot.custody.serial,
  manager: snapshot.custody.manager, network: { chainId: '296' }, asOf: { consensusTimestamp: at, block: '123' },
  status: 'live', source: 'rpc', valuation: { totalReturnRaw: '100', holdRaw: '85' }, net: { status: 'converted', netRaw: '13' } };
const purchase = { status: 'settled', transaction: '0.0.9185802-1796355000-000000001', amount: '2500000', decisionId,
  snapshotDigest: snapshot.digest, resource: '/signals/usdc-window/' + 'a'.repeat(64), delivered: true };
const decision = { id: decisionId, snapshot, market, coordination: { analyst: SIGNAL_BUYER } };
function services(rows = [purchase], { rateAt = '1796346000.000000000', paymentAt = at, readDecision = async () => decision } = {}) {
  return { readLedger: async () => rows, readDecision, query: async path => {
    if (path.startsWith('network/exchangerate')) return { timestamp: rateAt,
      current_rate: { expiration_time: 1796360000, cent_equivalent: 5, hbar_equivalent: 1 } };
    const transaction = path.slice('transactions/'.length);
    return { transactions: [{transaction_id: transaction, result: 'SUCCESS', name: 'CRYPTOTRANSFER', nonce: 0,
      scheduled: false, charged_tx_fee: 100, consensus_timestamp: transaction === purchase.transaction ? paymentAt : '1796354900.000000000',
      transfers: [{ account: SIGNAL_BUYER, amount: -2500000 }, { account: SIGNAL_MERCHANT, amount: 2500000 }]}] };
  }};
}

test('only a verified settled purchase for this NFT reduces its result against holding', async () => {
  const dataSpend = await measurePositionDataSpend(pos, services());
  assert.equal(dataSpend.status, 'reconciled');
  assert.deepEqual(dataSpend.payments.map(p => p.scope), ['recorded-replay', 'recorded-replay', 'this-position']);
  assert.equal(dataSpend.verifiedMicroUsd, '3750');
  assert.equal(dataSpend.positionCostMicroUsd, '1250');
  const desk = buildFundedDesk({ saucerswap: pos, dataSpend });
  assert.equal(desk.venues[1].afterGasAndDataRaw, '-1237');
  assert.equal(buildFundedDesk({ saucerswap: { ...pos, serial: '493' }, dataSpend }).venues[1].afterGasAndDataRaw, null);
  const other = await measurePositionDataSpend({ ...pos, serial: '493' }, services());
  assert.equal(other.payments.some(row => row.transaction === purchase.transaction), false);
  assert.equal(other.verifiedMicroUsd, '2500');
  assert.equal(other.positionCostMicroUsd, '0');
});

test('missing ledgers and unmatched purchases leave total data cost unknown', async () => {
  for (const input of [services(null), services([{ ...purchase, status: 'signed' }]), services([{ ...purchase, delivered: false }]),
    services([{ ...purchase, snapshotDigest: '0'.repeat(64) }]), services([purchase], { readDecision: async () => null })]) {
    const report = await measurePositionDataSpend(pos, input);
    assert.equal(report.positionCostMicroUsd, null);
    assert.equal(report.status, 'partial');
    assert.equal(buildFundedDesk({ saucerswap: pos, dataSpend: report }).venues[1].afterGasAndDataRaw, null);
  }
  const future = await measurePositionDataSpend(pos, services([purchase], { paymentAt: '1796355999.000000002' }));
  assert.equal(future.payments.length, 2);
  assert.equal(future.positionCostMicroUsd, '0');
  await assert.rejects(measurePositionDataSpend(pos, services([purchase], { rateAt: '1796360000.000000000' })), /historical exchange rate/);
});
