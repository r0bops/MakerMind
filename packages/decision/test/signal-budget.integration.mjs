import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildWindowOffer, windowRiskEffect } from '../live-window-signal.mjs';
import { readFundedDataSpend } from '../funded-data-spend.mjs';
import { prepareDeskDecisionStorage } from '../desk-decisions.mjs';
import { prepareEvaluationStorage } from '../desk-evaluations.mjs';
import { prepareDeskDecision } from '../desk-preparation.mjs';
import { SIGNAL_BUYER, SIGNAL_MERCHANT } from '../signal-receipt.mjs';
import { snapshotFixture, decisionAt, evidenceSnapshot } from './support/snapshot-evidence.mjs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Pool } from 'pg';
import { abandonUnpreparedSignalPayment, confirmSignalSpend, initializeSignalBudget, journalSignedSignalPayment,
  readSignalBudget, reserveSignalSpend } from '../signal-budget.mjs';

const connectionString = process.env.MAKERMIND_TEST_DATABASE_URL;
assert.ok(connectionString, 'Set MAKERMIND_TEST_DATABASE_URL to a disposable PostgreSQL database');

test('two purchases cannot claim the same signing allowance and an unresolved signed payment stays allocated', async () => {
  const pool = new Pool({ connectionString, max: 3 });
  const buyer = randomUUID();
  const decisionId = 'desk:' + 'c'.repeat(64);
  const inputs = (resource) => ({ buyer, resource, decisionId, amount: '2500000', merchant: 'merchant-fixture' });
  try {
    await initializeSignalBudget(pool, buyer, '2500000');
    await assert.rejects(readSignalBudget(pool, randomUUID()), /spending limit is required/);
    assert.deepEqual(await reserveSignalSpend(pool, { ...inputs('preview'), checkOnly: true }), { accepted: true, signNow: false });
    assert.equal((await readSignalBudget(pool, buyer)).allocated, '0');
    const proposals = ['reference-a', 'reference-b'];
    const results = await Promise.all(proposals.map((resource) => reserveSignalSpend(pool, inputs(resource))));
    assert.equal(results.filter((result) => result.signNow).length, 1);
    assert.equal(results.find((result) => !result.accepted).reason, 'SIGNAL_BUDGET_EXHAUSTED');
    const resource = proposals[results.findIndex(({ signNow }) => signNow)];
    await assert.rejects(reserveSignalSpend(pool, { ...inputs(resource), decisionId: 'desk:' + 'a'.repeat(64) }), /different decision/);
    await assert.rejects(reserveSignalSpend(pool, { ...inputs(resource), decisionId: null }), /different decision/);
    assert.equal((await reserveSignalSpend(pool, inputs(resource))).decision_id, decisionId);
    const transactionId = 'payment-fixture:' + buyer;
    await journalSignedSignalPayment(pool, { buyer, resource, payload: { signed: 'fixture' }, transactionId });
    await abandonUnpreparedSignalPayment(pool, { buyer, resource });
    assert.equal((await reserveSignalSpend(pool, inputs(resource))).signNow, false);
    assert.equal((await readSignalBudget(pool, buyer)).available, '0');
    await assert.rejects(confirmSignalSpend(pool, { buyer, resource, settlement: { success: true }, transactionId: 'wrong' }), /does not match/);
    const receipt = { buyer, resource, settlement: { success: true }, transactionId };
    const observation = { withSignal: 'DIVERGENT', count: 10 };
    await confirmSignalSpend(pool, { ...receipt, observation });
    await confirmSignalSpend(pool, receipt);
    await assert.rejects(confirmSignalSpend(pool, { ...receipt, observation: { count: 11 } }), /does not match/);
    const row = await reserveSignalSpend(pool, inputs(resource));
    assert.deepEqual(row.signal_observation, observation);
    assert.equal((await readSignalBudget(pool, buyer)).settled, '2500000');
    assert.equal((await reserveSignalSpend(pool, inputs('next'))).reason, 'SIGNAL_BUDGET_EXHAUSTED');
  } finally {
    await pool.end();
  }
});

test('the operator CLI binds the paid proposal to the buyer and merchant journals and the public transfer', async t => {
  const buyer = SIGNAL_BUYER, merchant = SIGNAL_MERCHANT;
  const pool = new Pool({ connectionString });
  const dir = await mkdtemp(join(tmpdir(), 'paid-handoff-'));
  const schema = 'handoff_' + randomUUID().replaceAll('-', '');
  // An isolated schema permits testing the exact registered role identities.
  await pool.query('CREATE SCHEMA ' + schema);
  const url = new URL(connectionString);
  url.searchParams.set('options', '-csearch_path=' + schema);
  const ledger = new Pool({ connectionString: url.href });
  t.after(async () => {
    await ledger.end();
    await pool.query('DROP SCHEMA ' + schema + ' CASCADE');
    await pool.end();
    await rm(dir, { recursive: true, force: true });
  });
  const plan = { ...snapshotFixture, asset: 'saucerswap', snapshot: evidenceSnapshot({ quote: { block: snapshotFixture.decisionBlock } }) };
  const { decision } = prepareDeskDecision(plan);
  const offer = buildWindowOffer(decision.snapshot, [1, 2].map(id => ({ id, price: '1.02', observedAt: decisionAt })), decisionAt);
  const transactionId = '0.0.1234-' + decisionAt + '-000000001';
  const resource = '/signals/usdc-window/' + offer.digest;
  const amount = '2500000';
  const receipt = { transactions: [{ name: 'CRYPTOTRANSFER', result: 'SUCCESS', nonce: 0, scheduled: false, transaction_id: transactionId,
    charged_tx_fee: 100, consensus_timestamp: decisionAt + '.000000002',
    transfers: [{ account: buyer, amount: -2500000 }, { account: merchant, amount: 2500000 }] }] };
  const planFile = join(dir, 'plan.json'), offerFile = join(dir, 'offer.json'), mirror = join(dir, 'mirror.mjs');
  await writeFile(planFile, JSON.stringify(plan));
  await writeFile(offerFile, JSON.stringify(offer));
  await writeFile(mirror, `globalThis.fetch = async url => {
    if (url !== ${JSON.stringify('https://testnet.mirrornode.hedera.com/api/v1/transactions/' + transactionId)}) throw Error('Unexpected request');
    return Response.json(${JSON.stringify(receipt)});
  };`);
  await initializeSignalBudget(ledger, buyer, amount);
  await reserveSignalSpend(ledger, { buyer, merchant, amount, resource, decisionId: decision.id });
  await journalSignedSignalPayment(ledger, { buyer, resource, transactionId, payload: { fixture: true } });
  const settlement = { success: true, transaction: transactionId };
  await confirmSignalSpend(ledger, { buyer, resource, transactionId, settlement,
    observation: { ...windowRiskEffect(offer.signal, decisionAt), fetchedAt: decisionAt, expiresAt: offer.signal.expiresAt,
      count: 2, snapshotDigest: decision.snapshotDigest, product: offer.signal.product } });
  const run = () => promisify(execFile)(process.execPath, ['--import', pathToFileURL(mirror).href,
    fileURLToPath(new URL('../prepare-desk-decision.mjs', import.meta.url)), planFile, '--paid-window=' + offerFile, '--payment=' + transactionId],
  { env: { ...process.env, MAKERMIND_X402_DATABASE_URL: url.href } });
  await assert.rejects(run(), /merchant delivery/);
  await ledger.query('INSERT INTO signal_delivery(transaction_id,resource,receipt) VALUES($1,$2,$3)', [transactionId, resource, settlement]);
  const prepared = JSON.parse((await run()).stdout);
  assert.equal(prepared.proposal.payment, transactionId);
  assert.equal(prepared.decision.id, decision.id);
  assert.equal(prepared.decision.paidSignal.withSignal, 'DIVERGENT');
  assert.equal(prepared.proposal.action, prepared.verdict.action);

  await t.test('a paid evaluation that ended in veto still charges only its own NFT', async t => {
    await prepareDeskDecisionStorage(ledger);
    await prepareEvaluationStorage(ledger);
    await ledger.query(`INSERT INTO desk_evaluation(request_id,phase,decision_id,result,work)
      VALUES($1,'complete',$2,$3,$4)`, [randomUUID(), decision.id, { outcome: 'VETO' }, { prepared }]);

    for (const key of ['MAKERMIND_X402_DATABASE_URL', 'MAKERMIND_DECISIONS_DATABASE_URL']) {
      const original = process.env[key];
      process.env[key] = url.href;
      t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
    }
    t.mock.method(globalThis, 'fetch', async path => {
      const { pathname } = new URL(path);
      if (pathname.endsWith('/network/exchangerate')) return Response.json({ timestamp: '1796340000.000000000',
        current_rate: { expiration_time: decisionAt + 100, cent_equivalent: 5, hbar_equivalent: 1 } });
      if (pathname.includes('/accounts/')) return Response.json({ account: SIGNAL_BUYER, created_timestamp: '1796340000.000000000' });
      const archive = ['0.0.9185802-1796346857-584932617', '0.0.9185802-1796354905-361806509'];
      const source = receipt.transactions[0];
      const transfers = [...archive, transactionId].map((id, i) => ({ ...source, transaction_id: id,
        consensus_timestamp: id === transactionId ? source.consensus_timestamp : '1796341000.00000000' + i }));
      if (pathname.endsWith('/transactions')) return Response.json({ transactions: transfers, links: { next: null } });
      return Response.json({ transactions: transfers.filter(row => pathname.endsWith('/' + row.transaction_id)) });
    });
    const { vault, serial, nft, manager } = decision.snapshot.custody;
    const position = { source: 'rpc', network: { chainId: '296' }, vault, serial, nft, manager,
      asOf: { hash: 'test-head', consensusTimestamp: decisionAt + '.000000005' } };
    const cost = await readFundedDataSpend(position);
    assert.equal(cost.status, 'reconciled');
    assert.equal(cost.positionCostMicroUsd, '1250');
    assert.equal(cost.payments.filter(row => row.scope === 'this-position')[0].transaction, transactionId);
    const other = await readFundedDataSpend({ ...position, serial: '493' });
    assert.equal(other.positionCostMicroUsd, '0');
    assert.ok(other.payments.every(row => row.transaction !== transactionId));
  });
});
