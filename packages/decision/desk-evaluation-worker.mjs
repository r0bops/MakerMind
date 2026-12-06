import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { Interface } from 'ethers';
import { deskAgentConnection, deskJournalKey } from './desk-agent-connection.mjs';
import { captureDecisionSnapshot } from './capture-decision-snapshot.mjs';
import { readDeskCoordination, verifyConnection } from './coordination.mjs';
import { openDeskDecisionStore } from './desk-decisions.mjs';
import { enqueueConfirmedBuys, prepareEvaluationStorage, saveEvaluation } from './desk-evaluations.mjs';
import { evaluateFundedPosition } from './evaluate-funded-position.mjs';
import { deskMessageMatches, reviewedDeskVerdict } from './desk-preparation.mjs';
import { reviewDeskProposal } from './risk-officer-review.mjs';
import { hederaAddress } from './hedera-market.mjs';
import { call } from './testnet-market-replay.mjs';

const trigger = '0xc3a43056a01819865bdb97b166feb0ac82e5b56019de5c747d3a3b74f7917ce0';
const refreshable = new Set(['QUOTE_AGE', 'REFERENCE_AGE', 'BLOCK_AGE', 'MARKET_BLOCK_AGE', 'QUOTE_EXPIRED', 'SNAPSHOT_EXPIRED', 'PROVIDER_TIMEOUT']);
const nonceAbi = new Interface(['function reductionNonce() view returns (uint256)']);
async function evaluate(triggerReceipt) {
  const receipt = triggerReceipt ?? (process.env.MAKERMIND_DECISION_TRIGGER || trigger);
  const report = await captureDecisionSnapshot(receipt);
  const { owner, id, executor } = report.market.config.vault;
  const coordination = deskAgentConnection(owner, id, executor);
  const registered = coordination.dedicated ? await verifyConnection(coordination) : null;
  const evaluation = await evaluateFundedPosition(report, { coordination, autonomousPosition: process.env.MAKERMIND_AUTONOMOUS_POSITION,
    readNonce: async snapshot => (await call(hederaAddress(snapshot.vault), nonceAbi, 'reductionNonce',
      [], {}, '0x' + BigInt(snapshot.decisionBlock.number).toString(16)))[0] });
  evaluation.result.coordination = coordination;
  if (evaluation.plan) {
    const decision = evaluation.prepared.decision;
    const journal = process.env.MAKERMIND_DESK_ROLE_JOURNAL;
    const roleKeysReady = journal
      ? ['analyst', 'risk'].every(role => deskJournalKey(decision, role, journal).publicKey.toStringRaw() === registered?.[role])
      : Boolean(process.env.MAKERMIND_HCS_ANALYST_KEY && process.env.MAKERMIND_HCS_RISK_KEY);
    if (!roleKeysReady || !/^[a-f0-9]{40}$/.test(decision.quant.commit) ||
        !process.env.MAKERMIND_EXECUTOR_ID || !process.env.MAKERMIND_EXECUTOR_KEY) {
      return { result: { ...evaluation.result, outcome: 'ESCALATE',
        reason: 'The worker needs its scoring revision and registered signing identities before requesting owner approval.' } };
    }
  }
  return evaluation;
}

async function command(file, args, { input, role } = {}) {
  const env = { ...process.env };
  for (const [key, allowed] of [['MAKERMIND_EXECUTOR_KEY', 'executor'], ['MAKERMIND_HCS_ANALYST_KEY', 'analyst'],
    ['MAKERMIND_HCS_RISK_KEY', 'risk']]) if (role !== allowed) delete env[key];
  const journal = env.MAKERMIND_DESK_ROLE_JOURNAL;
  delete env.MAKERMIND_DESK_ROLE_JOURNAL;
  if (journal && (role === 'analyst' || role === 'risk')) {
    env[role === 'analyst' ? 'MAKERMIND_HCS_ANALYST_KEY' : 'MAKERMIND_HCS_RISK_KEY'] = deskJournalKey(input.decision, role, journal).toStringRaw();
  }
  const dir = input && await mkdtemp(join(tmpdir(), 'desk-evaluation-'));
  try {
    if (input) {
      const path = join(dir, 'input.json');
      await writeFile(path, JSON.stringify(input), { mode: 0o600 });
      args = [...args, path];
    }
    const { stdout } = await promisify(execFile)(process.execPath,
      [fileURLToPath(new URL(file, import.meta.url)), ...args], { env, timeout: 75_000 });
    return JSON.parse(stdout);
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

const services = {
  evaluate, review: reviewDeskProposal, coordination: readDeskCoordination,
  publish: (role, input) => command('./publish-desk-hcs.mjs', [role], { input, role }),
  create: input => command('./desk-executor.mjs', ['create'], { input }),
  execute: (mode, id, owner) => command('./desk-executor.mjs', [mode, id, owner], { role: mode === 'submit' ? 'executor' : null }),
};

// The session lock survives individual commits. Save publication intent before
// sending to HCS. On restart observe the original message until expiry.
export async function advanceEvaluation(database, client, row, api = services) {
  const save = (phase, result = {}, note = null, work = null) => saveEvaluation(client, row.request_id, phase, result, note, work);
  const saveWork = work => client.query('UPDATE desk_evaluation SET work=$2 WHERE request_id=$1', [row.request_id, work]);
  if (row.phase === 'queued') {
    const attempt = row.work?.attempt ?? 0;
    const refreshDeadline = new Date(row.created_at).getTime() + 60_000;
    if (attempt && Date.now() >= refreshDeadline) return save('complete', { outcome: 'HOLD', reason: 'The market refresh window expired.' });
    if (row.work?.retryAt > Date.now()) return;
    let evaluation;
    try {
      evaluation = await api.evaluate(row.trigger_receipt);
    } catch (error) {
      if (['VAULT_MISMATCH', 'CUSTODY_MISMATCH'].includes(error.code)) {
        return save('complete', { outcome: 'BLOCKED', reason: error.code === 'CUSTODY_MISMATCH'
          ? 'The position is outside verified vault custody.' : 'The vault or its registered executor could not be verified.' });
      }
      if (!/fetch failed|timeout|timed out|HTTP 50[234]/i.test(error.message)) throw error;
      evaluation = { result: { outcome: 'UNAVAILABLE', reason: 'The market provider did not respond.', blockers: ['PROVIDER_TIMEOUT'] } };
    }
    const { result, plan, prepared } = evaluation;
    if (!plan && result.blockers?.length && result.blockers.every(code => refreshable.has(code)) &&
        attempt < 2 && Date.now() + 2000 < refreshDeadline) {
      // Do not bind a decision ID or reuse a model vote until the refreshed inputs qualify.
      return save('queued', {}, 'Refreshing market evidence after ' + result.blockers.join(', ') + '.',
        { attempt: attempt + 1, retryAt: Date.now() + 2000 });
    }
    if (attempt && Date.now() >= refreshDeadline) return save('complete', { outcome: 'HOLD', reason: 'The market refresh window expired.' });
    if (!plan) return save('complete', result);
    return save('publishing', result, null, { plan, prepared: { decision: prepared.decision, proposal: prepared.proposal, action: prepared.action }, step: 'analyst' });
  }
  const { decision_id: id, result: { owner } } = row;
  if (row.phase === 'publishing') {
    const { plan, prepared, step } = row.work;
    // A process may exit after ledger creation and before recording the handoff.
    if (await database.read({ owner, id })) return save('tracking');
    if (Date.parse(prepared.decision.expiresAt) <= Date.now()) {
      const risk = row.result.risk;
      if (risk && risk.status !== 'APPROVE') return save('complete', { outcome: risk.status, reason: risk.reason },
        'The reviewed decision expired before its HCS verdict could be confirmed.');
      return save('complete', { outcome: 'EXPIRED', reason: 'The pinned decision expired before owner review.' });
    }
    if (step === 'analyst' || step === 'risk') {
      await saveWork({ ...row.work, step: 'observe-' + step });
      await api.publish(step, prepared);
      return;
    }
    const { proposal, verdict } = await api.coordination(prepared.decision);
    if (proposal?.actor !== plan.coordination.analyst || !deskMessageMatches(proposal, prepared.proposal)) return;
    if (step === 'observe-analyst') {
      const review = await api.review({ ...prepared, proposal });
      const payload = reviewedDeskVerdict(prepared.decision, proposal.sequence, review);
      return save('publishing', { risk: { status: review.status, reason: review.reason, reviewer: payload.reviewer } },
        null, { ...row.work, step: 'risk', prepared: { ...prepared, verdict: payload, riskReview: review } });
    }
    if (verdict?.actor !== plan.coordination.risk || verdict.proposalSequence !== proposal.sequence ||
      !deskMessageMatches(verdict, prepared.verdict)) return;
    const hcs = { topic: plan.coordination.topic, proposalSequence: proposal.sequence, verdictSequence: verdict.sequence };
    if (verdict.status !== 'APPROVE') return save('complete', { outcome: verdict.status, reason: prepared.riskReview?.reason ?? verdict.reason, hcs });
    const created = await api.create(plan);
    if (created.id !== id) throw new Error('The ledger decision does not match the reviewed proposal');
    return save('tracking', { hcs });
  }
  const decision = await database.read({ owner, id });
  if (!decision) throw new Error('The tracked decision is unavailable');
  if (['pending-approval', 'approved'].includes(decision.status) && decision.expired) {
    await database.expire(owner);
    return;
  }
  const mode = decision.status === 'approved' ? 'submit'
    : ['submitting', 'submitted'].includes(decision.status) ? 'reconcile' : null;
  if (mode) {
    const response = await api.execute(mode, id, owner);
    if (response.state === 'pending-consensus') await api.execute('submit', id, owner);
    return save('tracking');
  }
  if (decision.status !== 'pending-approval') return save('complete', { outcome: decision.status.toUpperCase(),
    reason: decision.error ?? (decision.receipt ? 'The restricted executor receipt is available.' : decision.status) });
}

export async function workOnce(database, api = services) {
  const client = await database.pool.connect();
  try {
    const { rows: [{ locked }] } = await client.query("SELECT pg_try_advisory_lock(hashtext(current_schema() || '.desk-evaluation-worker')) AS locked");
    if (!locked) return;
    try {
      await client.query(`INSERT INTO desk_evaluation_worker VALUES (true, now())
        ON CONFLICT (singleton) DO UPDATE SET seen_at=excluded.seen_at`);
      const { rows: [row] } = await client.query("SELECT * FROM desk_evaluation WHERE phase IN ('queued','publishing','tracking') ORDER BY created_at LIMIT 1");
      if (!row) return;
      try {
        await advanceEvaluation(database, client, row, api);
      } catch (error) {
        console.error('Funded desk evaluation', row.request_id, error.message);
        // No key-bearing command output is exposed through the public endpoint.
        if (row.phase === 'queued') await saveEvaluation(client, row.request_id, 'complete', {
          outcome: 'UNAVAILABLE', reason: 'Could not verify fresh market, model or vault inputs.' });
        else await client.query('UPDATE desk_evaluation SET note=$2 WHERE request_id=$1',
          [row.request_id, row.phase === 'publishing' ? 'Waiting for verified publication before the decision expires.' : 'The worker is checking the original authorization and transaction.']);
      }
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtext(current_schema() || '.desk-evaluation-worker'))");
    }
  } finally {
    client.release();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.MAKERMIND_DECISIONS_DATABASE_URL) throw new Error('Set MAKERMIND_DECISIONS_DATABASE_URL');
  const database = openDeskDecisionStore(process.env.MAKERMIND_DECISIONS_DATABASE_URL);
  const pressure = process.env.MAKERMIND_PRESSURE_DATABASE_URL && openDeskDecisionStore(process.env.MAKERMIND_PRESSURE_DATABASE_URL);
  await prepareEvaluationStorage(database.pool);
  for (;;) {
    if (pressure) await enqueueConfirmedBuys(pressure.pool, database.pool).catch(error => console.error('Pressure evaluation handoff:', error.message));
    await workOnce(database).catch(error => console.error('Evaluation ledger:', error.message));
    await delay(2000);
  }
}
