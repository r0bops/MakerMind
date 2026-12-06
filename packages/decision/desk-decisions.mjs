import { STANDING_REDUCTION } from './desk-mandate.mjs';
import { assertStoredRisk } from './desk-risk.mjs';
import { Pool } from 'pg';
import { verifySnapshotDigest } from './decision-snapshot.mjs';
import { decisionExpiry, inspectDecisionFreshness, inspectSnapshotFreshness } from './desk-freshness.mjs';
import { deskExpiryIso, deskExpiryMillis } from './desk-expiry.mjs';
import { hederaAddress, validateMarketConfig } from './hedera-market.mjs';
import { transaction } from './postgres.mjs';
import { scoreReduction } from './hedera-decision-score.mjs';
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
    snapshot jsonb,
    snapshot_digest text,
    candidate jsonb,
    coordination jsonb,
    risk jsonb,
    reconciliation jsonb,
    approval jsonb,
    submission jsonb,
    receipt jsonb,
    error text,
    claimed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL
);
ALTER TABLE desk_decision ADD COLUMN IF NOT EXISTS snapshot jsonb;
ALTER TABLE desk_decision ADD COLUMN IF NOT EXISTS snapshot_digest text;
ALTER TABLE desk_decision ADD COLUMN IF NOT EXISTS candidate jsonb;
ALTER TABLE desk_decision ADD COLUMN IF NOT EXISTS coordination jsonb;
ALTER TABLE desk_decision ADD COLUMN IF NOT EXISTS risk jsonb;
ALTER TABLE desk_decision ADD COLUMN IF NOT EXISTS reconciliation jsonb;
ALTER TABLE desk_decision ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
CREATE INDEX IF NOT EXISTS desk_decision_owner ON desk_decision(owner_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS desk_mandate_submission ON desk_decision(owner_id,vault_id,(terms->>'mandateExpiry'))
  WHERE proposal->>'authorization'='standing-reduction' AND status IN ('submitting','submitted','settled','failed');
CREATE INDEX IF NOT EXISTS desk_decision_snapshot ON desk_decision(owner_id, snapshot_digest);
`;
const ACTIONS = new Set(['reduction']);
const NETWORKS = new Set(['hedera:testnet']);
const HASH = /^[a-f0-9]{64}$/;
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const storageByPool = new WeakMap();

function ensureDeskDecisionStorage(pool) {
  if (!storageByPool.has(pool)) {
    const initialization = prepareDeskDecisionStorage(pool).catch(error => {
      storageByPool.delete(pool);
      throw error;
    });
    storageByPool.set(pool, initialization);
  }
  return storageByPool.get(pool);
}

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

function checkVerdict({ mandate, terms, vault, owner, network, snapshot, now = Date.now() / 1000 }) {
  if (snapshot && (snapshot.eligible !== true || snapshot.status !== 'READY' || snapshot.verdict !== 'READY')) {
    return { status: 'VETO', reason: snapshot.reason ?? 'SNAPSHOT_INELIGIBLE' };
  }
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

function checkSnapshot({ snapshot, owner, vault, network, market }) {
  if (!snapshot) return null;
  assert(snapshot.eligible === true || snapshot.status === 'HOLD', 'The snapshot gate must be explicit');
  assert(typeof snapshot.digest === 'string' && HASH.test(snapshot.digest), 'The snapshot digest is required');
  assert(verifySnapshotDigest(snapshot), 'The snapshot digest does not reproduce');
  assert(snapshot.owner === owner, 'The snapshot owner differs from the decision owner');
  assert(snapshot.vault === vault, 'The snapshot vault differs from the decision vault');
  assert(snapshot.network === network, 'The snapshot network differs from the decision network');
  if (market) {
    assert(snapshot.marketId === market.id, 'The snapshot market differs from the decision market');
    assert(snapshot.pool?.id === market.venue.pool, 'The snapshot pool differs from the verified market');
    const expected0 = hederaAddress(market.baseIsToken0 ? market.base.id : market.quote.id);
    const expected1 = hederaAddress(market.baseIsToken0 ? market.quote.id : market.base.id);
    assert(snapshot.pool?.token0?.toLowerCase() === expected0 && snapshot.pool?.token1?.toLowerCase() === expected1,
      'The snapshot tokens differ from the verified market');
    assert(Number(snapshot.pool?.fee) === market.venue.fee, 'The snapshot fee tier differs from the verified market');
    assert(snapshot.reference?.source === market.reference.source, 'The snapshot reference differs from the verified market');
  }
  return snapshot;
}

export async function createDeskDecision(pool, input, { verifiedOperator = false, now = Math.floor(Date.now() / 1000) } = {}) {
  await ensureDeskDecisionStorage(pool);
  const { owner, vault, network = 'hedera:testnet', asset, action, terms, mandate, scoreInput,
    market = null, snapshot = null, candidate = null, coordination = null, risk = null } = input;
  assert(typeof owner === 'string' && owner.length, 'The verified owner is required');
  assert(typeof vault === 'string' && vault.length, 'The selected vault is required');
  assert(NETWORKS.has(network), 'Unsupported decision network');
  assert(ACTIONS.has(action), 'Unsupported decision action');
  const exactTerms = validateTerms(terms);
  assert(scoreInput && typeof scoreInput === 'object', 'The deterministic score input is required');
  const requestedExpiry = deskExpiryIso(input.expiresAt);
  assert(requestedExpiry, 'An expiry is required');
  const expiresAt = deskExpiryIso(decisionExpiry({ snapshot, terms: exactTerms, mandate, requestedExpiry }));
  assert(expiresAt, 'The decision expiry must be bounded by the snapshot, action and mandate');
  if (market) validateMarketConfig(market);
  checkSnapshot({ snapshot, owner, vault, network, market });
  if (snapshot?.eligible === true) {
    const freshness = inspectSnapshotFreshness(snapshot, { now, policy: snapshot.policy });
    assert(freshness.current, `The snapshot is not current at creation: ${freshness.reason}: ${freshness.detail}`);
  }
  if (verifiedOperator) {
    assert(snapshot && market?.id, 'A live operator decision requires the verified market and block-pinned snapshot');
    assert(candidate && typeof candidate.id === 'string' && candidate.id, 'A live operator decision requires a scored candidate');
  }
  if (snapshot) {
    assert(market && market.id, 'A verified market is required with a decision snapshot');
    assert(candidate && typeof candidate.id === 'string' && candidate.id, 'A scored candidate is required with a decision snapshot');
  }
  const termsHash = sha256(exactTerms);
  const fundedScore = verifiedOperator && (candidate?.scoreInput?.version === 2 || scoreInput.version === 2);
  if (fundedScore) {
    const { kind, ...inputs } = scoreInput;
    assert(kind === 'hedera-reduction' && candidate?.scoreInput?.version === 2 &&
      sha256(inputs) === sha256(candidate.scoreInput), 'The ledger scoring inputs differ from the reviewed candidate');
  }
  const scores = scoreInput.kind === 'hedera-reduction' ? scoreReduction(scoreInput) : scoreFixture(scoreInput);
  if (fundedScore) {
    assert(scores.output.versusHold === candidate.score &&
      (!candidate.scoreOutput || sha256(scores.output) === sha256(candidate.scoreOutput)),
    'The ledger score does not reproduce the reviewed candidate');
  }
  const quant = scoringManifest(candidate?.scoreInput?.version === 2 ? 'quant-scoring-v2' : 'quant-scoring-v1');
  const id = deskDecisionId({ owner, vault, network, asset, action, terms: exactTerms, verifiedOperator,
    marketId: market?.id ?? null, candidateId: candidate?.id ?? null,
    calldataHash: candidate?.calldata ? sha256(candidate.calldata.toLowerCase()) : null,
    snapshotDigest: snapshot?.digest ?? null, quantSha: quant.sha256, expiresAt, coordination });
  if (snapshot) {
    assert(snapshot.decisionId === id, 'The snapshot decision ID does not match the exact decision');
  }
  const verdict = checkVerdict({ mandate, terms: exactTerms, vault, owner, network, snapshot, now });
  const proposal = {
    summary: input.proposal ?? `Reduce SaucerSwap position ${exactTerms.serial} by the exact approved liquidity`,
    action, venue: 'SaucerSwap V2', owner, vault, network, asset: asset ?? null,
    terms: exactTerms, termsHash, expiresAt, source: verifiedOperator ? 'verified-testnet-operator' : 'rehearsal',
    authorization: mandate?.authorization ?? null,
    market: market ?? null, candidate: candidate ?? null, snapshotDigest: snapshot?.digest ?? null,
    calldata: candidate?.calldata ?? null, quant,
  };
  let status = verdict.status === 'VETO' ? 'vetoed' : 'pending-approval';
  if (mandate?.authorization === STANDING_REDUCTION) {
    assert(verifiedOperator && candidate?.eligible === true && scoreInput.version === 2 &&
      scores.output?.versusHold === candidate.score && BigInt(candidate.score) > 0n, 'Autonomous reduction needs a verified positive Quant score');
    assertStoredRisk({ id, owner, vault, network, action, terms: exactTerms, candidate, coordination, risk, quant,
      snapshotDigest: snapshot.digest, expiresAt }, { now });
    if (verdict.status === 'APPROVE') status = 'approved';
  }
  return transaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [id]);
    const { rows: [existing] } = await client.query('SELECT * FROM desk_decision WHERE id = $1', [id]);
    if (existing) {
      assert(existing.owner_id === owner && existing.terms_hash === termsHash, 'Decision ID was already bound to different terms');
      assert(!candidate || sha256(existing.candidate) === sha256(candidate),
        'Decision ID was already bound to a different candidate or calldata');
      return serialize(existing);
    }
    const { rows: [created] } = await client.query(`
      INSERT INTO desk_decision(id, owner_id, vault_id, network, asset, action, terms, terms_hash, status,
        proposal, scores, verdict, quant, snapshot, snapshot_digest, candidate, coordination, risk, expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING *
    `, [id, owner, vault, network, asset ?? null, action, exactTerms, termsHash, status,
      proposal, scores, verdict, quant, snapshot, snapshot?.digest ?? null, candidate, coordination, risk, expiresAt]);
    return serialize(created);
  });
}

function serialize(row) {
  if (!row) return null;
  return {
    id: row.id, owner: row.owner_id, vault: row.vault_id, network: row.network, asset: row.asset,
    action: row.action, terms: row.terms, termsHash: row.terms_hash, status: row.status,
    proposal: row.proposal, scores: row.scores, verdict: row.verdict, quant: row.quant,
    snapshot: row.snapshot, snapshotDigest: row.snapshot_digest ?? row.snapshot?.digest ?? null,
    candidate: row.candidate, coordination: row.coordination, risk: row.risk,
    reconciliation: row.reconciliation,
    approval: row.approval, submission: row.submission && { transactionId: row.submission.transactionId, recordedAt: row.submission.recordedAt }, receipt: row.receipt, error: row.error,
    claimedAt: row.claimed_at ?? null,
    createdAt: row.created_at, updatedAt: row.updated_at, expiresAt: deskExpiryIso(row.expires_at),
    expired: deskExpiryMillis(row.expires_at) <= Date.now() && !['settled', 'failed', 'rejected', 'vetoed'].includes(row.status),
  };
}

export async function readDeskDecision(pool, { owner, id }) {
  await ensureDeskDecisionStorage(pool);
  const { rows: [row] } = await pool.query('SELECT * FROM desk_decision WHERE owner_id = $1 AND id = $2', [owner, id]);
  return serialize(row);
}

export async function readDeskDecisions(pool, owner, limit = 20) {
  await ensureDeskDecisionStorage(pool);
  const { rows } = await pool.query('SELECT * FROM desk_decision WHERE owner_id = $1 ORDER BY created_at DESC LIMIT $2', [owner, limit]);
  return rows.map(serialize);
}

export async function attachDeskSnapshot(pool, { owner, id, snapshot, candidate = null }) {
  await ensureDeskDecisionStorage(pool);
  assert(snapshot && typeof snapshot.digest === 'string' && HASH.test(snapshot.digest), 'A reproducible snapshot is required');
  assert(verifySnapshotDigest(snapshot), 'The snapshot digest does not reproduce');
  return transaction(pool, async (client) => {
    const { rows: [row] } = await client.query('SELECT * FROM desk_decision WHERE owner_id = $1 AND id = $2 FOR UPDATE', [owner, id]);
    assert(row, 'Unknown owner decision');
    assert(snapshot.decisionId === id && snapshot.owner === owner && snapshot.vault === row.vault_id,
      'The snapshot does not match the owner-scoped decision');
    if (row.snapshot_digest === snapshot.digest) return serialize(row);
    assert(!row.snapshot_digest, 'A different snapshot is already attached to this decision');
    assert(['pending-approval', 'vetoed'].includes(row.status), 'A snapshot cannot rewrite an approved or submitted decision');
    const status = snapshot.eligible === true && snapshot.status === 'READY' ? row.status : 'vetoed';
    const error = status === 'vetoed' ? snapshot.reason ?? 'SNAPSHOT_INELIGIBLE' : row.error;
    const { rows: [updated] } = await client.query(`UPDATE desk_decision SET snapshot=$3, snapshot_digest=$4,
      candidate=COALESCE($5, candidate), status=$6, error=$7, updated_at=clock_timestamp()
      WHERE owner_id=$1 AND id=$2 RETURNING *`,
    [owner, id, snapshot, snapshot.digest, candidate, status, error]);
    return serialize(updated);
  });
}

export async function recordDeskRisk(pool, { owner, id, coordination = null, risk = null }) {
  await ensureDeskDecisionStorage(pool);
  return transaction(pool, async (client) => {
    const { rows: [row] } = await client.query('SELECT * FROM desk_decision WHERE owner_id = $1 AND id = $2 FOR UPDATE', [owner, id]);
    assert(row, 'Unknown owner decision');
    if (row.coordination && coordination && sha256(row.coordination) !== sha256(coordination)) {
      throw new Error('Different coordination records are already bound to this decision');
    }
    if (row.risk && risk && sha256(row.risk) !== sha256(risk)) {
      throw new Error('A different Risk Officer record is already bound to this decision');
    }
    const { rows: [updated] } = await client.query(`UPDATE desk_decision SET coordination=COALESCE($3, coordination),
      risk=COALESCE($4, risk), updated_at=clock_timestamp() WHERE owner_id=$1 AND id=$2 RETURNING *`,
    [owner, id, coordination, risk]);
    return serialize(updated);
  });
}

export async function recordDeskReconciliation(pool, { owner, id, reconciliation }) {
  await ensureDeskDecisionStorage(pool);
  assert(reconciliation && typeof reconciliation === 'object', 'A reconciliation result is required');
  return transaction(pool, async (client) => {
    const { rows: [row] } = await client.query('SELECT * FROM desk_decision WHERE owner_id = $1 AND id = $2 FOR UPDATE', [owner, id]);
    assert(row, 'Unknown owner decision');
    const { rows: [updated] } = await client.query(`UPDATE desk_decision SET reconciliation=$3,
      updated_at=clock_timestamp() WHERE owner_id=$1 AND id=$2 RETURNING *`, [owner, id, reconciliation]);
    return serialize(updated);
  });
}

export async function rejectDeskDecision(pool, { owner, id, reason = 'OWNER_REJECTED' }) {
  await ensureDeskDecisionStorage(pool);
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

export async function approveDeskDecision(pool, { owner, id, termsHash, approval, now = Math.floor(Date.now() / 1000) }) {
  await ensureDeskDecisionStorage(pool);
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
    assert(deskExpiryMillis(row.expires_at) > now * 1000, 'Decision approval expired');
    assert(row.verdict?.status === 'APPROVE', 'A vetoed decision cannot be approved');
    assert(row.snapshot_digest || !row.snapshot, 'A snapshot is bound but has no digest');
    const current = inspectDecisionFreshness(serialize(row), { now });
    assert(current.current, `Decision approval is not current: ${current.reason}: ${current.detail}`);
    const { rows: [updated] } = await client.query(`UPDATE desk_decision SET status='approved', approval=$3,
      updated_at=clock_timestamp() WHERE owner_id=$1 AND id=$2 RETURNING *`, [owner, id, approval]);
    return serialize(updated);
  });
}

export async function claimDeskSubmission(pool, { owner, id, termsHash, now = Math.floor(Date.now() / 1000) }) {
  await ensureDeskDecisionStorage(pool);
  return transaction(pool, async (client) => {
    const { rows: [row] } = await client.query('SELECT * FROM desk_decision WHERE owner_id=$1 AND id=$2 FOR UPDATE', [owner, id]);
    assert(row, 'Unknown owner decision');
    assert(row.terms_hash === termsHash, 'Submission does not match the exact terms');
    if (row.status === 'submitting' || row.status === 'submitted' || row.status === 'settled') return serialize(row);
    assert(row.status === 'approved', `Decision is ${row.status}, not approved`);
    assert(deskExpiryMillis(row.expires_at) > now * 1000, 'Decision expired before submission');
    assert(row.verdict?.status === 'APPROVE', 'A vetoed decision cannot be submitted');
    if (row.proposal?.authorization === STANDING_REDUCTION) {
      assert(row.proposal.source === 'verified-testnet-operator', 'Unverified standing mandate');
      assertStoredRisk(serialize(row), { now });
    } else assert(row.approval?.transactionId, 'Owner approval is missing');
    assert(row.proposal?.source !== 'verified-testnet-operator' || row.snapshot_digest,
      'Live submission requires a verified decision snapshot');
    const current = inspectDecisionFreshness(serialize(row), { now });
    assert(current.current, `Decision submission is not current: ${current.reason}: ${current.detail}`);
    const { rows: [updated] } = await client.query(`UPDATE desk_decision SET status='submitting',
      claimed_at=clock_timestamp(), updated_at=clock_timestamp() WHERE owner_id=$1 AND id=$2 RETURNING *`, [owner, id]);
    return serialize(updated);
  });
}

export async function recordDeskSubmission(pool, { owner, id, transactionId, signedBytes }) {
  await ensureDeskDecisionStorage(pool);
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

export async function recoverDeskClaim(pool, { owner, id, staleBefore }) {
  await ensureDeskDecisionStorage(pool);
  return transaction(pool, async (client) => {
    const { rows: [row] } = await client.query('SELECT * FROM desk_decision WHERE owner_id=$1 AND id=$2 FOR UPDATE', [owner, id]);
    assert(row, 'Unknown owner decision');
    if (row.status !== 'submitting' || row.submission) return serialize(row);
    assert(row.claimed_at && new Date(row.claimed_at) <= new Date(staleBefore),
      'The claim is not stale enough to recover');
    const { rows: [updated] } = await client.query(`UPDATE desk_decision SET status='approved', claimed_at=NULL,
      reconciliation=$3, updated_at=clock_timestamp() WHERE owner_id=$1 AND id=$2 RETURNING *`,
    [owner, id, { state: 'recovered-before-journal', recoveredAt: new Date().toISOString(),
      note: 'The worker claimed the decision but never journaled signed bytes, so no chain action could exist.' }]);
    return serialize(updated);
  });
}

export async function reconcileDeskDecision(pool, { owner, id, receipt }) {
  await ensureDeskDecisionStorage(pool);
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
      reconciliation=COALESCE($5, reconciliation), updated_at=clock_timestamp()
      WHERE owner_id=$1 AND id=$2 RETURNING *`,
    [owner, id, receipt.status === 'SUCCESS' ? 'settled' : 'failed', receipt,
      { state: receipt.status === 'SUCCESS' ? 'confirmed-success' : 'confirmed-failure',
        resolvedAt: new Date().toISOString(), transactionId: receipt.transactionId }]);
    return serialize(updated);
  });
}

export async function expireDeskDecisions(pool, owner) {
  await ensureDeskDecisionStorage(pool);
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
    recordRisk: (input) => recordDeskRisk(pool, input),
    recordReconciliation: (input) => recordDeskReconciliation(pool, input),
    recoverClaim: (input) => recoverDeskClaim(pool, input),
    reconcile: (input) => reconcileDeskDecision(pool, input),
    expire: (owner) => expireDeskDecisions(pool, owner),
  };
}

export const deskDecisionId = ({ owner, vault, network, asset, action, terms, verifiedOperator = false,
  marketId = null, candidateId = null, calldataHash = null, snapshotDigest = null, quantSha = null,
  expiresAt = null, coordination = null }) =>
  `desk:${sha256({ owner, vault, network, asset: asset ?? null, action, terms,
    ...(verifiedOperator ? { verifiedOperator } : {}),
    ...(coordination?.dedicated ? { coordination } : {}),
    ...(marketId ? { marketId } : {}), ...(candidateId ? { candidateId } : {}),
    ...(calldataHash ? { calldataHash } : {}),
    ...(snapshotDigest ? { snapshotDigest } : {}), ...(quantSha ? { quantSha } : {}),
    ...(expiresAt != null ? { expiresAt: deskExpiryIso(expiresAt) } : {}) })}`;
