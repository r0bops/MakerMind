import { Pool } from 'pg';
import { transaction } from './postgres.mjs';
import { scoreFixture } from './quant-scoring.mjs';
import { scoringManifest } from './scoring-fingerprint.mjs';
import { sha256 } from './trail.mjs';

const schema = `
CREATE TABLE IF NOT EXISTS desk_decision (
    id text PRIMARY KEY,
    owner_id text NOT NULL,
    vault_id text NOT NULL,
    network text NOT NULL,
    asset text NOT NULL,
    action text NOT NULL CHECK (action IN ('reduction')),
    terms jsonb NOT NULL,
    terms_hash text NOT NULL,
    status text NOT NULL CHECK (status IN ('pending-approval','approved','submitting','submitted','settled','failed','rejected','vetoed','expired')),
    proposal jsonb NOT NULL,
    scores jsonb NOT NULL,
    verdict jsonb NOT NULL,
    quant jsonb NOT NULL,
    approval jsonb,
    submission jsonb,
    receipt jsonb,
    error text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS desk_decision_owner ON desk_decision(owner_id, created_at DESC);
`;
const ACTIONS = new Set(['reduction']);
const NETWORKS = new Set(['hedera:testnet']);
const HASH = /^[a-f0-9]{64}$/;
const assert = (condition, message) => { if (!condition) throw new Error(message); };
let ready;

export function prepareDeskDecisionStorage(pool) {
  return transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('makermind-desk-decisions'))");
    await client.query(schema);
  });
}

function poolFrom(connectionString) {
  return new Pool({ connectionString, max: 4, connectionTimeoutMillis: 2500, statement_timeout: 6000, allowExitOnIdle: true });
}

function validateTerms(terms) {
  assert(terms && typeof terms === 'object' && !Array.isArray(terms), 'Decision terms are required');
  assert(/^\d+$/.test(String(terms.serial)) && BigInt(terms.serial) > 0n, 'A position serial is required');
  assert(/^\d+$/.test(String(terms.liquidity)) && BigInt(terms.liquidity) > 0n, 'The exact liquidity is required');
  assert(/^\d+$/.test(String(terms.amount0Min)) && /^\d+$/.test(String(terms.amount1Min)), 'Both token minima are required');
  assert(/^\d+$/.test(String(terms.nonce)), 'The vault approval nonce is required');
  const deadline = Number(terms.deadline);
  assert(Number.isSafeInteger(deadline) && deadline > 0, 'A unix deadline is required');
  return { ...terms, serial: String(terms.serial), liquidity: String(terms.liquidity),
    amount0Min: String(terms.amount0Min), amount1Min: String(terms.amount1Min),
    nonce: String(terms.nonce), deadline };
}

function checkVerdict({ mandate, terms, vault, owner, network, now = Date.now() / 1000 }) {
  if (!mandate || mandate.active !== true) return { status: 'VETO', reason: 'MANDATE_INACTIVE' };
  if (mandate.owner && mandate.owner !== owner) return { status: 'VETO', reason: 'OWNER_MISMATCH' };
  if (mandate.vault && mandate.vault !== vault) return { status: 'VETO', reason: 'VAULT_MISMATCH' };
  if (mandate.network && mandate.network !== network) return { status: 'VETO', reason: 'NETWORK_MISMATCH' };
  if (Number(mandate.expiry) <= now || Number(terms.deadline) <= now) return { status: 'VETO', reason: 'APPROVAL_EXPIRED' };
  if (mandate.autoReduce !== true) return { status: 'VETO', reason: 'REDUCTION_NOT_DELEGATED' };
  const bps = Number(mandate.maxReductionBps ?? 0);
  if (!Number.isSafeInteger(bps) || bps <= 0 || bps > 10_000) return { status: 'VETO', reason: 'INVALID_MANDATE' };
  const removed = BigInt(terms.liquidity);
  const position = BigInt(mandate.positionLiquidity ?? terms.positionLiquidity ?? terms.liquidity);
  if (position > 0n && removed * 10_000n > position * BigInt(bps)) return { status: 'VETO', reason: 'MANDATE_SIZE_LIMIT' };
  if (mandate.maxHbarFee != null && Number(terms.maxHbarFee ?? 0) > Number(mandate.maxHbarFee)) return { status: 'VETO', reason: 'FEE_LIMIT' };
  return { status: 'APPROVE', reason: 'WITHIN_MANDATE' };
}

export async function createDeskDecision(pool, input, { verifiedOperator = false } = {}) {
  await (ready ??= prepareDeskDecisionStorage(pool));
  const { owner, vault, network = 'hedera:testnet', asset, action, terms, mandate, scoreInput, expiresAt } = input;
  assert(typeof owner === 'string' && owner.length, 'The verified owner is required');
  assert(typeof vault === 'string' && vault.length, 'The selected vault is required');
  assert(NETWORKS.has(network), 'Unsupported decision network');
  assert(ACTIONS.has(action), 'Unsupported decision action');
  const exactTerms = validateTerms(terms);
  assert(scoreInput && typeof scoreInput === 'object', 'The deterministic score input is required');
  assert(expiresAt && Number.isFinite(Date.parse(expiresAt)), 'An expiry is required');
  const termsHash = sha256(exactTerms);
  const id = deskDecisionId({ owner, vault, network, asset, action, terms: exactTerms, verifiedOperator });
  const scores = scoreFixture(scoreInput);
  const verdict = checkVerdict({ mandate, terms: exactTerms, vault, owner, network });
  const quant = scoringManifest();
  const proposal = {
    summary: input.proposal ?? `Reduce SaucerSwap position ${exactTerms.serial} by the exact approved liquidity`,
    action, venue: 'SaucerSwap V2', owner, vault, network, asset: asset ?? null,
    terms: exactTerms, termsHash, expiresAt, source: verifiedOperator ? 'verified-testnet-operator' : 'rehearsal',
  };
  const status = verdict.status === 'VETO' ? 'vetoed' : 'pending-approval';
  return transaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [id]);
    const { rows: [existing] } = await client.query('SELECT * FROM desk_decision WHERE id = $1', [id]);
    if (existing) {
      assert(existing.owner_id === owner && existing.terms_hash === termsHash, 'Decision ID was already bound to different terms');
      return serialize(existing);
    }
    const { rows: [created] } = await client.query(`
      INSERT INTO desk_decision(id, owner_id, vault_id, network, asset, action, terms, terms_hash, status,
        proposal, scores, verdict, quant, expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *
    `, [id, owner, vault, network, asset ?? null, action, exactTerms, termsHash, status,
      proposal, scores, verdict, quant, expiresAt]);
    return serialize(created);
  });
}

function serialize(row) {
  if (!row) return null;
  return {
    id: row.id, owner: row.owner_id, vault: row.vault_id, network: row.network, asset: row.asset,
    action: row.action, terms: row.terms, termsHash: row.terms_hash, status: row.status,
    proposal: row.proposal, scores: row.scores, verdict: row.verdict, quant: row.quant,
    approval: row.approval, submission: row.submission && { transactionId: row.submission.transactionId, recordedAt: row.submission.recordedAt }, receipt: row.receipt, error: row.error,
    createdAt: row.created_at, updatedAt: row.updated_at, expiresAt: row.expires_at,
    expired: Date.parse(row.expires_at) <= Date.now() && !['settled', 'failed', 'rejected', 'vetoed'].includes(row.status),
  };
}

export async function readDeskDecision(pool, { owner, id }) {
  await (ready ??= prepareDeskDecisionStorage(pool));
  const { rows: [row] } = await pool.query('SELECT * FROM desk_decision WHERE owner_id = $1 AND id = $2', [owner, id]);
  return serialize(row);
}

export async function readDeskDecisions(pool, owner, limit = 20) {
  await (ready ??= prepareDeskDecisionStorage(pool));
  const { rows } = await pool.query('SELECT * FROM desk_decision WHERE owner_id = $1 ORDER BY created_at DESC LIMIT $2', [owner, limit]);
  return rows.map(serialize);
}

export async function rejectDeskDecision(pool, { owner, id, reason = 'OWNER_REJECTED' }) {
  await (ready ??= prepareDeskDecisionStorage(pool));
  return transaction(pool, async (client) => {
    const { rows: [row] } = await client.query('SELECT * FROM desk_decision WHERE owner_id = $1 AND id = $2 FOR UPDATE', [owner, id]);
    assert(row, 'Unknown owner decision');
    if (row.status === 'rejected') return serialize(row);
    assert(row.status === 'pending-approval', 'Only a pending decision can be rejected');
    const { rows: [updated] } = await client.query(`UPDATE desk_decision SET status='rejected', error=$3,
      updated_at=clock_timestamp() WHERE owner_id=$1 AND id=$2 RETURNING *`, [owner, id, reason]);
    return serialize(updated);
  });
}

export async function approveDeskDecision(pool, { owner, id, termsHash, approval }) {
  await (ready ??= prepareDeskDecisionStorage(pool));
  assert(HASH.test(termsHash), 'The exact terms hash is required');
  assert(approval && typeof approval === 'object' && typeof approval.transactionId === 'string' && approval.transactionId.length,
    'A verified owner approval transaction is required');
  return transaction(pool, async (client) => {
    const { rows: [row] } = await client.query('SELECT * FROM desk_decision WHERE owner_id = $1 AND id = $2 FOR UPDATE', [owner, id]);
    assert(row, 'Unknown owner decision');
    assert(row.owner_id === owner && row.terms_hash === termsHash, 'Approval does not match the decision owner and exact terms');
    if (['approved', 'submitting', 'submitted', 'settled'].includes(row.status)) {
      if (row.approval?.transactionId === approval.transactionId) return serialize(row);
      throw new Error('A different approval is already recorded for this decision');
    }
    assert(row.status === 'pending-approval', 'Only a pending decision can be approved');
    assert(Date.parse(row.expires_at) > Date.now(), 'Decision approval expired');
    assert(row.verdict?.status === 'APPROVE', 'A vetoed decision cannot be approved');
    const { rows: [updated] } = await client.query(`UPDATE desk_decision SET status='approved', approval=$3,
      updated_at=clock_timestamp() WHERE owner_id=$1 AND id=$2 RETURNING *`, [owner, id, approval]);
    return serialize(updated);
  });
}

export async function claimDeskSubmission(pool, { owner, id, termsHash }) {
  await (ready ??= prepareDeskDecisionStorage(pool));
  return transaction(pool, async (client) => {
    const { rows: [row] } = await client.query('SELECT * FROM desk_decision WHERE owner_id=$1 AND id=$2 FOR UPDATE', [owner, id]);
    assert(row, 'Unknown owner decision');
    assert(row.terms_hash === termsHash, 'Submission does not match the exact terms');
    if (row.status === 'submitting' || row.status === 'submitted' || row.status === 'settled') return serialize(row);
    assert(row.status === 'approved', `Decision is ${row.status}, not approved`);
    assert(Date.parse(row.expires_at) > Date.now(), 'Decision expired before submission');
    assert(row.verdict?.status === 'APPROVE', 'A vetoed decision cannot be submitted');
    assert(row.approval?.transactionId, 'Owner approval is missing');
    const { rows: [updated] } = await client.query(`UPDATE desk_decision SET status='submitting',
      updated_at=clock_timestamp() WHERE owner_id=$1 AND id=$2 RETURNING *`, [owner, id]);
    return serialize(updated);
  });
}

export async function recordDeskSubmission(pool, { owner, id, transactionId, signedBytes }) {
  await (ready ??= prepareDeskDecisionStorage(pool));
  assert(typeof transactionId === 'string' && transactionId.length, 'The signed transaction reference is required');
  return transaction(pool, async (client) => {
    const { rows: [row] } = await client.query('SELECT * FROM desk_decision WHERE owner_id=$1 AND id=$2 FOR UPDATE', [owner, id]);
    assert(row, 'Unknown owner decision');
    if (row.submission?.transactionId === transactionId) {
      assert(row.submission.signedBytes === signedBytes, 'Signed transaction bytes changed');
      return serialize(row);
    }
    assert(!row.submission, 'A different transaction is already journaled for this decision');
    assert(row.status === 'submitting', 'Only a claimed decision can record a submission');
    const { rows: [updated] } = await client.query(`UPDATE desk_decision SET status='submitted', submission=$3,
      updated_at=clock_timestamp() WHERE owner_id=$1 AND id=$2 RETURNING *`,
    [owner, id, { transactionId, signedBytes, recordedAt: new Date().toISOString() }]);
    return serialize(updated);
  });
}

export async function readSignedDeskSubmission(pool, { owner, id }) {
  const { rows: [row] } = await pool.query('SELECT submission FROM desk_decision WHERE owner_id=$1 AND id=$2', [owner, id]);
  return row?.submission ?? null;
}

export async function reconcileDeskDecision(pool, { owner, id, receipt }) {
  await (ready ??= prepareDeskDecisionStorage(pool));
  assert(receipt && ['SUCCESS', 'FAILED'].includes(receipt.status) && typeof receipt.transactionId === 'string',
    'A terminal receipt is required');
  return transaction(pool, async (client) => {
    const { rows: [row] } = await client.query('SELECT * FROM desk_decision WHERE owner_id=$1 AND id=$2 FOR UPDATE', [owner, id]);
    assert(row, 'Unknown owner decision');
    if (row.receipt?.transactionId === receipt.transactionId) {
      assert(row.receipt.status === receipt.status, 'The same receipt cannot settle to two outcomes');
      return serialize(row);
    }
    assert(row.submission?.transactionId && row.submission.transactionId === receipt.transactionId,
      'Receipt does not match the journaled submission');
    assert(['submitted', 'submitting'].includes(row.status), 'Only a submitted decision can be reconciled');
    const { rows: [updated] } = await client.query(`UPDATE desk_decision SET status=$3, receipt=$4,
      updated_at=clock_timestamp() WHERE owner_id=$1 AND id=$2 RETURNING *`,
    [owner, id, receipt.status === 'SUCCESS' ? 'settled' : 'failed', receipt]);
    return serialize(updated);
  });
}

export async function expireDeskDecisions(pool, owner) {
  await (ready ??= prepareDeskDecisionStorage(pool));
  const { rows } = await pool.query(`UPDATE desk_decision SET status='expired', updated_at=clock_timestamp()
    WHERE owner_id=$1 AND status IN ('pending-approval','approved') AND expires_at <= clock_timestamp() RETURNING *`, [owner]);
  return rows.map(serialize);
}

export function openDeskDecisionStore(connectionString) {
  const pool = poolFrom(connectionString);
  return {
    pool,
    close: () => pool.end(),
    create: (input, options) => createDeskDecision(pool, input, options),
    read: (input) => readDeskDecision(pool, input),
    list: (owner, limit) => readDeskDecisions(pool, owner, limit),
    reject: (input) => rejectDeskDecision(pool, input),
    approve: (input) => approveDeskDecision(pool, input),
    claim: (input) => claimDeskSubmission(pool, input),
    recordSubmission: (input) => recordDeskSubmission(pool, input),
    reconcile: (input) => reconcileDeskDecision(pool, input),
    expire: (owner) => expireDeskDecisions(pool, owner),
  };
}

export const deskDecisionId = ({ owner, vault, network, asset, action, terms, verifiedOperator = false }) => `desk:${sha256({ owner, vault, network, asset: asset ?? null, action, terms, ...(verifiedOperator ? { verifiedOperator } : {}) })}`;
