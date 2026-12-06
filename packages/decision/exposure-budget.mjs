import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Transaction } from 'ethers';
import { tokenUnits } from './price-mark.mjs';
import { transaction } from './postgres.mjs';
import { bridgePlanHash, verifyBridgeTransfer } from './layerzero-bridge.mjs';

// Resolve next to this package both when the decision tests run from the
// package and when Next bundles this module from packages/dashboard.
function migration(name) {
  const candidates = [
    join(process.cwd(), 'migrations', name),
    join(process.cwd(), '..', 'decision', 'migrations', name),
    join(process.cwd(), 'packages', 'decision', 'migrations', name),
    join(process.env.MAKERMIND_DECISION_ROOT ?? '', 'migrations', name),
  ];
  const found = candidates.find((path) => path && existsSync(path));
  if (!found) throw new Error(`Decision migration ${name} was not found`);
  return readFileSync(found, 'utf8');
}
const schema = migration('001-exposure-budget.sql');
const bridgeSchema = migration('003-bridge-exposure.sql');
const hashFormat = /^[a-f0-9]{64}$/;
const kinds = ['position', 'order', 'quote', 'bridge'];
const assert = (condition, message) => { if (!condition) throw new Error(message); };

async function locked(pool, owner, operation) {
  return transaction(pool, async (client) => {
    const { rows: [mandate] } = await client.query(`
      SELECT *, valid_until > clock_timestamp() AS fresh
      FROM exposure_mandate WHERE owner_id = $1 FOR UPDATE
    `, [owner]);
    assert(mandate, 'Unknown owner exposure mandate');
    return operation(client, mandate);
  });
}

function validateEntry({ id, venue, kind, amount }) {
  assert(typeof id === 'string' && id.length && typeof venue === 'string' && venue.length &&
    kinds.includes(kind) && tokenUnits(amount, 'exposure amount') > 0n, 'Invalid exposure entry');
}

const findEntry = async (client, owner, id) => (await client.query(
  'SELECT * FROM exposure_entry WHERE owner_id = $1 AND action_id = $2', [owner, id],
)).rows[0];
const usedAmount = async (client, owner) => (await client.query(
  'SELECT COALESCE(SUM(amount), 0)::text AS used FROM exposure_entry WHERE owner_id = $1', [owner],
)).rows[0].used;

export async function prepareExposureStorage(pool) {
  await transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('makermind-exposure-storage'))");
    await client.query(schema);
    await client.query(bridgeSchema);
  });
}

// The starting amounts are upper bounds in USD micro-units from the same validated valuation.
export async function initializeBudget(pool, { owner, capacity, valuation, validUntil, observed }) {
  assert(typeof owner === 'string' && owner.length && typeof valuation === 'string' && valuation.length &&
    tokenUnits(capacity, 'exposure capacity') > 0n && Number.isFinite(Date.parse(validUntil)), 'Invalid exposure mandate');
  observed.forEach(validateEntry);
  await transaction(pool, async (client) => {
    await client.query('INSERT INTO exposure_mandate(owner_id, capacity, valuation_id, valid_until) VALUES ($1, $2, $3, $4)',
      [owner, capacity, valuation, validUntil]);
    for (const { id, venue, kind, amount } of observed) {
      await client.query(`
        INSERT INTO exposure_entry(owner_id, action_id, venue, kind, original_amount, amount, state, valuation_id)
        VALUES ($1, $2, $3, $4, $5, $5, 'live', $6)
      `, [owner, id, venue, kind, amount, valuation]);
    }
  });
}

export async function reserveExposure(pool, { owner, valuation, termsHash, ...entry }) {
  validateEntry(entry);
  assert(hashFormat.test(termsHash), 'Reservation requires an exact terms hash');
  return locked(pool, owner, (client, mandate) => reserveLocked(client, mandate, { owner, valuation, termsHash, ...entry }));
}

async function reserveLocked(client, mandate, { owner, valuation, termsHash, ...entry }) {
  const { id, venue, kind } = entry;
  const amount = BigInt(entry.amount);
  const existing = await findEntry(client, owner, id);
  if (existing) {
    assert(existing.terms_hash === termsHash && existing.valuation_id === valuation && existing.venue === venue &&
      existing.kind === kind && BigInt(existing.original_amount) === amount, 'Action ID was already bound to different terms');
    if (existing.state === 'reserved' && !mandate.fresh) return { accepted: false, reason: 'INVALID_VALUATION' };
    return { accepted: existing.state === 'reserved', state: existing.state };
  }
  if (!mandate.fresh || mandate.valuation_id !== valuation) return { accepted: false, reason: 'INVALID_VALUATION' };
  const position = BigInt(await usedAmount(client, owner));
  if (position + amount > BigInt(mandate.capacity)) return { accepted: false, reason: 'EXPOSURE_LIMIT' };
  await client.query(`
    INSERT INTO exposure_entry(owner_id, action_id, venue, kind, original_amount, amount, state, valuation_id, terms_hash)
    VALUES ($1, $2, $3, $4, $5, $5, 'reserved', $6, $7)
  `, [owner, id, venue, kind, amount.toString(), valuation, termsHash]);
  return { accepted: true, state: 'reserved' };
}

export async function reserveAfterVerifiedReduction(pool, { owner, valuation, source, destination }) {
  const before = tokenUnits(source.beforeAmount, 'source position exposure');
  const after = tokenUnits(source.afterAmount, 'remaining source exposure');
  const checkpoint = tokenUnits(source.sequence, 'Hedera consensus checkpoint');
  validateEntry(destination);
  assert(before > after && checkpoint > 0n && hashFormat.test(destination.termsHash) && /^0x[a-f0-9]{64}$/.test(source.evidence) &&
    destination.kind === 'position' && source.venue !== destination.venue && source.id !== destination.id, 'Invalid venue shift');
  return locked(pool, owner, async (client, mandate) => {
    if (mandate.valuation_id !== valuation) return { accepted: false, reason: 'INVALID_VALUATION' };
    const current = await findEntry(client, owner, source.id);
    assert(current?.kind === 'position' && current.venue === source.venue && current.valuation_id === valuation,
      'Reduction evidence does not match the source position');
    if (current.terminal_ref === source.evidence) {
      assert(BigInt(current.amount) === after && BigInt(current.terminal_sequence) === checkpoint, 'Source receipt was already reconciled');
    } else {
      assert(current.state === 'live' && BigInt(current.amount) === before &&
        checkpoint > BigInt(current.terminal_sequence ?? 0), 'Source position changed after the shift was planned');
      await client.query(`UPDATE exposure_entry SET amount = $3, state = $4, terminal_ref = $5, terminal_sequence = $6
        WHERE owner_id = $1 AND action_id = $2`, [owner, source.id, after.toString(), after === 0n ? 'closed' : 'live', source.evidence, source.sequence]);
    }
    return reserveLocked(client, mandate, { owner, valuation, ...destination });
  });
}

export function reserveBridgeExposure(pool, { owner, id, valuation, amount, plan }) {
  return reserveExposure(pool, { owner, id, valuation, amount, kind: 'bridge',
    venue: `layerzero:${plan.sourceEid}`, termsHash: bridgePlanHash(plan) });
}

async function findBridgeSubmission(client, { owner, id, valuation, amount, plan }) {
  const { rows: [entry] } = await client.query(`
    SELECT e.state, e.valuation_id, e.original_amount, e.terms_hash, e.transaction_id, s.signed_transaction
    FROM exposure_entry e JOIN bridge_submission s USING (owner_id, action_id)
    WHERE e.owner_id = $1 AND e.action_id = $2
  `, [owner, id]);
  if (!entry) return null;
  assert(entry.valuation_id === valuation && BigInt(entry.original_amount) === tokenUnits(amount, 'bridge exposure amount') &&
    entry.terms_hash === bridgePlanHash(plan), 'Action ID was already bound to different bridge terms');
  return { state: entry.state, sourceHash: entry.transaction_id, signedTransaction: entry.signed_transaction };
}

export function readBridgeSubmission(pool, job) {
  return findBridgeSubmission(pool, job);
}

export async function journalSignedBridge(pool, job, { sender, unsigned, sign }) {
  const { owner, id, valuation, amount, plan } = job;
  const venue = `layerzero:${plan.sourceEid}`;
  const candidate = { id, venue, kind: 'bridge', amount, termsHash: bridgePlanHash(plan) };
  validateEntry(candidate);
  return locked(pool, owner, async (client, mandate) => {
    const existing = await findBridgeSubmission(client, job);
    if (existing) return existing;
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`bridge-executor:${plan.sourceEid}:${sender}`]);
    const { rowCount } = await client.query(`SELECT 1 FROM bridge_submission WHERE source_eid = $1 AND sender = $2 AND sender_nonce = $3`,
      [plan.sourceEid, sender, unsigned.nonce]);
    if (rowCount !== 0) return { state: 'EXECUTOR_NONCE_RESERVED' };
    const { rows: [{ fresh }] } = await client.query('SELECT $1::timestamptz > clock_timestamp() AS fresh', [mandate.valid_until]);
    const reservation = await reserveLocked(client, { ...mandate, fresh }, { owner, valuation, ...candidate });
    if (!reservation.accepted) return { state: reservation.reason ?? reservation.state };
    if (BigInt(await usedAmount(client, owner)) > BigInt(mandate.capacity)) return { state: 'EXPOSURE_LIMIT' };
    const raw = await sign(unsigned);
    const signed = Transaction.from(raw);
    assert(signed.hash && signed.from?.toLowerCase() === sender && signed.unsignedHash === Transaction.from(unsigned).unsignedHash,
      'Signed bridge transaction differs from the prepared call');
    await client.query(`INSERT INTO bridge_submission(owner_id, action_id, source_eid, sender, sender_nonce, signed_transaction)
      VALUES ($1, $2, $3, $4, $5, $6)`, [owner, id, plan.sourceEid, sender, unsigned.nonce, raw]);
    await client.query(`UPDATE exposure_entry SET state = 'submitted', transaction_id = $3 WHERE owner_id = $1 AND action_id = $2`,
      [owner, id, signed.hash]);
    return { state: 'submitted', sourceHash: signed.hash, signedTransaction: raw };
  });
}

export async function claimExposureSigning(pool, { owner, id, termsHash }) {
  return locked(pool, owner, async (client, mandate) => {
    if (!mandate.fresh || BigInt(await usedAmount(client, owner)) > BigInt(mandate.capacity)) return false;
    const result = await client.query(`
      UPDATE exposure_entry SET state = 'signing'
      WHERE owner_id = $1 AND action_id = $2 AND state = 'reserved' AND terms_hash = $3 AND valuation_id = $4
    `, [owner, id, termsHash, mandate.valuation_id]);
    return result.rowCount === 1;
  });
}

// Persist the exact transaction reference before broadcasting. A restarted worker reconciles this ID.
export async function recordExposureSubmission(pool, { owner, id, transactionId }) {
  assert(typeof transactionId === 'string' && transactionId.length, 'Transaction reference is required');
  return locked(pool, owner, async (client) => {
    const entry = await findEntry(client, owner, id);
    if (entry?.state === 'submitted' && entry.transaction_id === transactionId) return;
    assert(entry?.state === 'signing', 'Only claimed signing can attach a transaction reference');
    await client.query("UPDATE exposure_entry SET state = 'submitted', transaction_id = $3 WHERE owner_id = $1 AND action_id = $2",
      [owner, id, transactionId]);
  });
}

export async function releaseUnsignedExposure(pool, { owner, id }) {
  return locked(pool, owner, async (client) => {
    const entry = await findEntry(client, owner, id);
    if (entry?.state === 'closed' && entry.terminal_ref === 'unsigned') return true;
    if (entry?.state !== 'reserved') return false;
    await client.query("UPDATE exposure_entry SET state = 'closed', amount = 0, terminal_ref = 'unsigned' WHERE owner_id = $1 AND action_id = $2",
      [owner, id]);
    return true;
  });
}

// Accept only final observations from a venue reconciler. Keep outstanding exposure reserved while execution is ambiguous.
export function reconcileExposure(pool, request) {
  return reconcileConfirmed(pool, request);
}

export function reconcileVenueShiftExposure(pool, request, { sourceTx, tokenId, hcs = null }) {
  const { id, transactionId: destinationTx, finalAmount: exposure, expectedTermsHash } = request;
  assert(/^0x[a-f0-9]{64}$/.test(sourceTx) && /^0x[a-f0-9]{64}$/.test(destinationTx) && hashFormat.test(expectedTermsHash) &&
    id === `robinhood-testnet:uniswap-v4:shift:${sourceTx}` && tokenUnits(tokenId, 'destination position ID') > 0n &&
    tokenUnits(exposure, 'venue shift exposure') > 0n, 'Invalid verified venue shift activity');
  return reconcileConfirmed(pool, request, undefined, async (client, entry) => {
    assert(entry.kind === 'position' && entry.venue === 'robinhood-testnet:uniswap-v4', 'Venue shift does not match a Uniswap position');
    const payload = { sourceTx, destinationTx, exposure, tokenId };
    if (hcs) payload.hcs = hcs;
    await client.query(`INSERT INTO venue_shift_activity(owner_id, action_id, payload)
      VALUES ($1, $2, $3) ON CONFLICT(owner_id, action_id) DO NOTHING`,
    [request.owner, id, payload]);
  });
}

export async function reconcileBridgeExposure(pool, { owner, id, discoverDestination, ...evidence }) {
  let verified = await verifyBridgeTransfer(evidence);
  const termsHash = bridgePlanHash(evidence.plan);
  if (verified.state === 'in-transit') {
    const saved = await locked(pool, owner, async (client) => {
      const entry = await findEntry(client, owner, id);
      assert(entry?.kind === 'bridge' && entry.transaction_id === verified.sourceHash && entry.terms_hash === termsHash,
        'Bridge evidence does not match a submitted reservation');
      if (entry.state === 'closed') {
        const { rows: [delivery] } = await client.query(`SELECT payload FROM bridge_activity
          WHERE owner_id = $1 AND action_id = $2 AND status = 'DELIVERED'`, [owner, id]);
        assert(delivery?.payload.sourceHash === verified.sourceHash && delivery.payload.guid === verified.guid &&
          delivery.payload.destinationHash, 'Closed bridge has no matching delivery record');
        return delivery.payload.destinationHash;
      }
      assert(entry.state === 'submitted', 'Bridge evidence does not match a submitted reservation');
      await journalBridgeActivity(client, owner, id, { plan: evidence.plan, verified });
      return null;
    });
    let destinationHash = saved;
    if (!destinationHash && discoverDestination) {
      const found = await discoverDestination({ sourceEid: evidence.plan.sourceEid, destinationEid: evidence.plan.terms.destination,
        sourceHash: verified.sourceHash, guid: verified.guid });
      if (!found.destinationHash) return { ...verified, scanStatus: found.scanStatus };
      destinationHash = found.destinationHash;
    }
    if (!destinationHash) return verified;
    verified = await verifyBridgeTransfer({ ...evidence, destinationHash });
  }
  const bridge = { termsHash, plan: evidence.plan, verified };
  await reconcileConfirmed(pool, { owner, id, transactionId: verified.sourceHash, finalAmount: '0', sequence: verified.sequence,
    evidence: `layerzero:${verified.destinationHash ?? verified.sourceHash}:${verified.guid ?? 'reverted'}` }, bridge);
  return verified;
}

async function journalBridgeActivity(client, owner, id, { plan, verified }) {
  const { state, sourceHash, destinationHash, sourceTimestamp, destinationTimestamp, guid } = verified;
  const payload = { sourceEid: plan.sourceEid, destinationEid: plan.terms.destination, sourceHash, guid };
  const pending = [state === 'reverted' ? 'REVERTED' : 'IN_TRANSIT', sourceTimestamp, { ...payload,
    amount: plan.terms.amount, amountEid: plan.sourceEid }];
  const rows = [pending];
  if (state === 'delivered') rows.push(['DELIVERED', destinationTimestamp, { ...payload,
    destinationHash, amount: verified.amount, amountEid: plan.terms.destination }]);
  for (const [status, timestamp, data] of rows) {
    await client.query(`INSERT INTO bridge_activity(owner_id, action_id, status, observed_at, payload)
      VALUES ($1, $2, $3, to_timestamp($4), $5) ON CONFLICT(owner_id, action_id, status) DO NOTHING`,
    [owner, id, status, timestamp, data]);
  }
}

async function reconcileConfirmed(pool, { owner, id, transactionId, finalAmount, evidence, sequence, expectedTermsHash }, bridge, journalSettlement) {
  const amount = tokenUnits(finalAmount, 'reconciled amount');
  const checkpoint = tokenUnits(sequence, 'venue evidence sequence');
  assert(typeof evidence === 'string' && evidence.length && evidence !== 'unsigned' && checkpoint > 0n,
    'Terminal venue evidence is required');
  return locked(pool, owner, async (client) => {
    const entry = await findEntry(client, owner, id);
    assert(entry && entry.transaction_id === (transactionId ?? null), 'Venue evidence does not match the tracked action');
    if (expectedTermsHash !== undefined) {
      assert(hashFormat.test(expectedTermsHash) && entry.terms_hash === expectedTermsHash, 'Venue evidence does not match the reserved terms');
    }
    if (entry.kind === 'bridge') {
      assert(bridge?.termsHash === entry.terms_hash, 'Bridge exposure requires verified destination settlement or source revert');
    } else {
      assert(!bridge, 'Bridge evidence cannot reconcile another exposure kind');
    }
    if (entry.terminal_ref === evidence) {
      assert(BigInt(entry.amount) === amount && BigInt(entry.terminal_sequence) === checkpoint,
        'Same evidence cannot settle to two amounts or sequences');
      if (bridge) await journalBridgeActivity(client, owner, id, bridge);
      if (journalSettlement) await journalSettlement(client, entry);
      return;
    }
    assert(entry.state === 'submitted' || entry.state === 'live', 'Execution is still unconfirmed');
    assert(entry.terminal_sequence === null || checkpoint > BigInt(entry.terminal_sequence), 'Older venue evidence cannot replace a newer balance');
    // Record an overrun as observed so it reduces future headroom, even if an adapter violates its bounds.
    await client.query(
      'UPDATE exposure_entry SET state = $3, amount = $4, terminal_ref = $5, terminal_sequence = $6 WHERE owner_id = $1 AND action_id = $2',
      [owner, id, amount === 0n ? 'closed' : 'live', finalAmount, evidence, sequence],
    );
    if (bridge) await journalBridgeActivity(client, owner, id, bridge);
    if (journalSettlement) await journalSettlement(client, entry);
  });
}

export async function renewExposureValuation(pool, { owner, previousValuation, valuation, validUntil, observed }) {
  assert(typeof valuation === 'string' && valuation.length && valuation !== previousValuation &&
    Number.isFinite(Date.parse(validUntil)), 'Invalid refreshed valuation');
  observed.forEach(({ amount }) => assert(tokenUnits(amount, 'live exposure amount') > 0n, 'Report terminal positions before revaluation'));
  return locked(pool, owner, async (client, mandate) => {
    assert(mandate.valuation_id === previousValuation, 'The valuation was already replaced');
    const { rows: entries } = await client.query("SELECT action_id, state, terminal_sequence FROM exposure_entry WHERE owner_id = $1 AND state <> 'closed'", [owner]);
    assert(!entries.some(({ state }) => state === 'signing' || state === 'submitted'), 'Reconcile outstanding transactions before revaluation');
    const live = entries.filter(({ state }) => state === 'live');
    const byId = new Map(observed.map((entry) => [entry.id, entry]));
    assert(byId.size === live.length && observed.length === live.length && live.every((entry) => {
      const item = byId.get(entry.action_id);
      return item && tokenUnits(item.sequence, 'valuation sequence') >= BigInt(entry.terminal_sequence ?? 0);
    }), 'Refreshed valuation must cover all live exposure at current venue checkpoints');
    await client.query("UPDATE exposure_entry SET state = 'closed', amount = 0, terminal_ref = 'unsigned' WHERE owner_id = $1 AND state = 'reserved'", [owner]);
    for (const { id, amount, sequence, evidence } of observed) {
      assert(typeof evidence === 'string' && evidence.length && evidence !== 'unsigned', 'Valuation evidence is required');
      await client.query(
        'UPDATE exposure_entry SET amount = $3, valuation_id = $4, terminal_ref = $5, terminal_sequence = $6 WHERE owner_id = $1 AND action_id = $2',
        [owner, id, amount, valuation, evidence, sequence],
      );
    }
    await client.query('UPDATE exposure_mandate SET valuation_id = $2, valid_until = $3 WHERE owner_id = $1', [owner, valuation, validUntil]);
  });
}

export async function readExposureBudget(pool, owner) {
  return locked(pool, owner, async (client, mandate) => {
    const { rows } = await client.query(`
      SELECT kind, state, SUM(amount)::text AS amount FROM exposure_entry
      WHERE owner_id = $1 AND amount > 0 GROUP BY kind, state
    `, [owner]);
    const used = rows.reduce((sum, row) => sum + BigInt(row.amount), 0n);
    const available = BigInt(mandate.capacity) - used;
    return { capacity: mandate.capacity, used: used.toString(), available: (available > 0n ? available : 0n).toString(),
      exposures: rows };
  });
}

export async function readExposureLedger(pool, owner) {
  return locked(pool, owner, async (client, mandate) => {
    const { rows } = await client.query(`
      SELECT action_id, venue, kind, original_amount, amount, state, valuation_id, terms_hash,
        transaction_id, terminal_ref, terminal_sequence
      FROM exposure_entry WHERE owner_id = $1 ORDER BY state, action_id
    `, [owner]);
    const entries = rows.map((row) => ({
      id: row.action_id, venue: row.venue, kind: row.kind,
      originalAmount: row.original_amount, amount: row.amount, state: row.state,
      valuation: row.valuation_id, termsHash: row.terms_hash, transactionId: row.transaction_id,
      terminalRef: row.terminal_ref, terminalSequence: row.terminal_sequence,
    }));
    const sum = (predicate) => entries.filter(predicate).reduce((total, entry) => total + BigInt(entry.amount), 0n);
    const reserved = sum((entry) => ['reserved', 'signing', 'submitted'].includes(entry.state));
    const settled = sum((entry) => entry.state === 'live');
    const released = entries.filter((entry) => entry.terminalRef === 'unsigned').reduce((total, entry) => total + BigInt(entry.originalAmount), 0n);
    const used = sum((entry) => BigInt(entry.amount) > 0n);
    const available = BigInt(mandate.capacity) - used;
    return {
      owner, capacity: mandate.capacity, valuation: mandate.valuation_id, validUntil: mandate.valid_until,
      used: used.toString(), available: (available > 0n ? available : 0n).toString(),
      reserved: reserved.toString(), settled: settled.toString(), released: released.toString(),
      entries, observedAt: new Date().toISOString(), source: 'owner-exposure-ledger',
    };
  });
}

export async function readExposureAction(pool, { owner, id }) {
  const entry = await findEntry(pool, owner, id);
  if (!entry) return null;
  return { state: entry.state, venue: entry.venue, termsHash: entry.terms_hash, transactionId: entry.transaction_id };
}

export async function readVenueShiftSettlement(pool, { owner, id }) {
  const { rows: [settlement] } = await pool.query('SELECT payload FROM venue_shift_activity WHERE owner_id = $1 AND action_id = $2', [owner, id]);
  return settlement?.payload ?? null;
}

export function recordVenueShiftAudit(pool, { owner, id }, evidence) {
  assert(evidence.verified === true && /^0\.0\.\d+$/.test(evidence.topic) &&
    /^[1-9]\d*$/.test(evidence.sequence), 'A verified Hedera audit is required');
  const publication = { topic: evidence.topic, sequence: evidence.sequence };
  return transaction(pool, async (client) => {
    const { rows: [row] } = await client.query(
      'SELECT payload FROM venue_shift_activity WHERE owner_id=$1 AND action_id=$2 FOR UPDATE', [owner, id]);
    const payload = row?.payload;
    assert(payload?.sourceTx === evidence.sourceTx && payload.destinationTx === evidence.destinationTx &&
      (payload.hcs?.evidenceHash ?? (await findEntry(client, owner, id))?.terminal_ref) === evidence.evidenceHash,
      'Audit differs from the recorded venue shift');
    if (payload.hcsPublication) {
      assert(payload.hcsPublication.topic === publication.topic && payload.hcsPublication.sequence === publication.sequence,
        'A different audit publication is already recorded');
      return;
    }
    await client.query('UPDATE venue_shift_activity SET payload=$3 WHERE owner_id=$1 AND action_id=$2',
      [owner, id, { ...payload, hcsPublication: publication }]);
  });
}
