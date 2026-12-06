import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openDeskDecisionStore, prepareDeskDecisionStorage } from '../desk-decisions.mjs';
import { evaluateFundedPosition } from '../evaluate-funded-position.mjs';
import { STANDING_REDUCTION } from '../desk-mandate.mjs';
import { executionCalldata, REDUCTION_ABI } from '../desk-recovery.mjs';
import { workOnce } from '../desk-evaluation-worker.mjs';
import { enqueueConfirmedBuys, prepareEvaluationStorage, readEvaluation, requestEvaluation } from '../desk-evaluations.mjs';
import { prepareDeskDecision } from '../desk-preparation.mjs';
import { checkDeskVerdict } from '../desk-risk.mjs';
import { createRuns } from '../hedera-pressure-runs.mjs';
import { evidenceSnapshot, snapshotFixture } from './support/snapshot-evidence.mjs';

const dbUrl = process.env.MAKERMIND_TEST_DATABASE_URL;
assert.ok(dbUrl, 'Set MAKERMIND_TEST_DATABASE_URL to a disposable database');

for (const verdict of ['HOLD', 'VETO', 'ESCALATE', 'APPROVE', 'AUTO', 'BAD_CUSTODY', 'REVOKED']) {
  test('funded evaluation through the ledger: ' + verdict, async t => {
    const url = new URL(dbUrl);
    const schema = 'evaluation_' + randomUUID().replaceAll('-', '');
    const admin = openDeskDecisionStore(dbUrl);
    await admin.pool.query('CREATE SCHEMA ' + schema);
    url.searchParams.set('options', '-csearch_path=' + schema);
    const db = openDeskDecisionStore(url.href);
    t.after(async () => {
      await db.close();
      await admin.pool.query('DROP SCHEMA ' + schema + ' CASCADE');
      await admin.close();
    });
    await prepareEvaluationStorage(db.pool);
    await prepareDeskDecisionStorage(db.pool);
    const hold = verdict === 'HOLD';
    const auto = verdict === 'AUTO';
    let evaluations = 0;
    const config = structuredClone(snapshotFixture.market);
    if (!hold) config.reference = { source: 'test:exact-pair', kind: 'direct', mapping: 'Fixture pair' };
    const snapshot = evidenceSnapshot({ config, feeExchangeRate: { cent_equivalent: 1, hbar_equivalent: 1000000, expiration_time: Math.floor(Date.now() / 1000) + 120 }, reference: { kind: config.reference.kind, priceBaseUnits: '96000000' } });
    const { coordination } = snapshotFixture;
    const records = {};
    const calls = [];
    const reason = verdict === 'VETO' ? 'RISK_OFFICER_VETO: ' + 'Detailed market observations. '.repeat(20) : 'Test reviewer response';
    const swapId = '0.0.11721056@1796412251.208713380';
    const api = {
      evaluate: triggerReceipt => {
        assert.equal(triggerReceipt, hold ? swapId : null);
        evaluations++;
        if (verdict === 'BAD_CUSTODY' || verdict === 'REVOKED') {
          throw Object.assign(new Error('Read-time authority check failed'), { code: verdict === 'BAD_CUSTODY' ? 'CUSTODY_MISMATCH' : 'VAULT_MISMATCH' });
        }
        if (auto && evaluations === 1) return { result: { outcome: 'HOLD', blockers: ['QUOTE_AGE'] } };
        return evaluateFundedPosition({ snapshot, market: { config }, qualification: { eligible: true, executionReady: !hold,
          mandate: auto ? { autoReduce: true, autoRangeChange: false, maxReductionBps: 500, maxActionsPerDay: 1, expiry: snapshot.expiresAt } : null } }, {
        autonomousPosition: auto ? snapshot.vault + ':' + snapshot.custody.serial : null,
        coordination, readNonce: async () => 7n,
        vote: async () => ({ votes: ['jev', 'luna', 'gemini'].map(id => ({ id, choice: auto ? 'REDUCE_5' : 'REDUCE_25', confidence: 1, executeProbability: 1 })) }),
      }); },
      publish: async (role, prepared) => {
        calls.push(role);
        const analyst = role === 'analyst';
        records[analyst ? 'proposal' : 'verdict'] = { ...(analyst ? prepared.proposal : prepared.verdict),
          actor: coordination[role], sequence: analyst ? 3 : 4 };
      },
      coordination: async () => records,
      review: async () => ({ status: auto ? 'APPROVE' : verdict, reason, model: { model: 'test-reviewer' } }),
      create: async plan => {
        const { decision } = prepareDeskDecision(plan);
        const input = { ...plan, ...decision, market: config, expiresAt: decision.expiresAt,
          risk: checkDeskVerdict({ decision, ...records }), mandate: { active: true, autoReduce: true, authorization: plan.authorization,
            maxReductionBps: 5000, expiry: snapshot.expiresAt, positionLiquidity: snapshot.custody.liquidity } };
        if (verdict === 'APPROVE') {
          await assert.rejects(db.create({ ...input, scoreInput: { ...plan.scoreInput, retained0: '0' } },
            { verifiedOperator: true }), /scoring inputs differ/);
          await assert.rejects(db.create({ ...input, candidate: { ...decision.candidate, score: '0' } },
            { verifiedOperator: true }), /does not reproduce/);
          assert.equal(await db.read({ owner: decision.owner, id: decision.id }), null);
        }
        return db.create(input, { verifiedOperator: true });
      },
      execute: async (mode, id, owner) => {
        calls.push(mode);
        const decision = await db.read({ owner, id });
        if (mode === 'submit') {
          await db.claim({ owner, id, termsHash: decision.termsHash });
          await db.recordSubmission({ owner, id, transactionId: 'test-transaction', signedBytes: 'test-journal' });
        } else await db.reconcile({ owner, id, receipt: { transactionId: 'test-transaction', status: 'SUCCESS' } });
        return {};
      },
    };
    const [request, duplicate] = await Promise.all([requestEvaluation(db.pool), requestEvaluation(db.pool)]);
    assert.equal(duplicate, request);
    let selected = request;
    if (hold) {
      await db.pool.query(createRuns);
      selected = randomUUID();
      const receipt = { status: 'confirmed', evaluationRequestId: selected };
      await db.pool.query("INSERT INTO hedera_pressure_runs VALUES (1,300,$1,'','{}',$2)", [swapId,receipt]);
      await db.pool.query("UPDATE desk_evaluation SET phase='complete' WHERE request_id=$1",[request]);
      await Promise.all([enqueueConfirmedBuys(db.pool, db.pool), enqueueConfirmedBuys(db.pool, db.pool)]);
      assert.equal((await db.pool.query("SELECT count(*) FROM desk_evaluation WHERE trigger_receipt=$1",[swapId])).rows[0].count, '1');
    }
    const read = () => readEvaluation(db, selected);
    await workOnce(db, api);
    if (['BAD_CUSTODY', 'REVOKED'].includes(verdict)) {
      assert.equal((await read()).outcome, 'BLOCKED');
      assert.equal((await read()).decisionId, null);
      assert.deepEqual(calls, []);
      return;
    }
    if (auto) {
      assert.match((await read()).note, /Refreshing market evidence/);
      assert.equal((await read()).decisionId, null);
      await workOnce(db, api);
      assert.equal(evaluations, 1);
      await db.pool.query("UPDATE desk_evaluation SET work=jsonb_set(work,'{retryAt}','0') WHERE request_id=$1", [request]);
      await workOnce(db, api);
    }
    const id = (await read()).decisionId;
    assert.match(id, /^desk:[a-f0-9]{64}$/);
    if (hold) {
      assert.equal((await read()).outcome, 'HOLD');
      assert.equal((await read()).decision, null);
      assert.deepEqual(calls, []);
      return;
    }
    // Every tick reopens persisted work, as after a worker restart.
    await workOnce(db, api);
    if (verdict === 'APPROVE') {
      const original = records.proposal;
      records.proposal = { ...original, calldataHash: 'f'.repeat(64) };
      await workOnce(db, api);
      assert.equal((await read()).risk, undefined);
      records.proposal = { ...original, payment: 'unexpected' };
      await workOnce(db, api);
      assert.equal((await read()).risk, undefined);
      records.proposal = original;
    }
    await workOnce(db, api);
    await workOnce(db, api);
    if (verdict === 'APPROVE') {
      const original = records.verdict;
      records.verdict = { ...original, reviewer: 'different-model' };
      await workOnce(db, api);
      assert.equal((await read()).phase, 'publishing');
      records.verdict = original;
    }
    await workOnce(db, api);
    const observed = await read();
    assert.equal(observed.decisionId, id);
    assert.deepEqual(calls, ['analyst', 'risk']);
    if (!auto && verdict !== 'APPROVE') {
      assert.equal(observed.outcome, verdict);
      assert.equal(observed.phase, 'complete');
      if (verdict === 'VETO') {
        assert.equal(records.verdict.reason, 'RISK_OFFICER_VETO');
        assert.match(records.verdict.reviewDigest, /^[a-f0-9]{64}$/);
        assert.equal(observed.reason, reason);
      }
      assert.equal(observed.decision, null);
      return;
    }
    assert.equal(observed.decision.status, auto ? 'approved' : 'pending-approval');
    assert.equal(observed.decision.id, id);
    const { owner, termsHash } = observed.decision;
    if (auto) {
      assert.equal(observed.decision.approval, null);
      assert.equal(observed.decision.proposal.authorization, STANDING_REDUCTION);
      assert.equal(REDUCTION_ABI.parseTransaction({ data: executionCalldata(observed.decision) }).name, 'executeMandateReduction');
    } else await db.approve({ owner, id, termsHash, approval: { transactionId: 'test-owner-approval' } });
    for (let step = 0; step < 3; step++) await workOnce(db, api);
    const settled = await read();
    assert.equal(settled.decision.id, id);
    assert.equal(settled.outcome, 'SETTLED');
    assert.equal(settled.decision.receipt.transactionId, settled.decision.submission.transactionId);
    assert.deepEqual(calls, ['analyst', 'risk', 'submit', 'reconcile']);
  });
}
