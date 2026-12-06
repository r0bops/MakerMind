// Enrol just the two verified positions in an owner-scoped pilot budget. A pending
// move keeps its entire destination amount reserved across retries and restarts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { transaction } from './postgres.mjs';
import { prepareExposureStorage } from './exposure-budget.mjs';
import { rehearsalPolicy, valueUsdMicros } from './mainnet-rehearsal-policy.mjs';
import { DECISION_MODELS } from './decision-models.mjs';
import { RISK_OFFICER_MODEL } from './risk-officer-review.mjs';
import { sha256 } from './trail.mjs';

const schema = readFileSync(new URL('./migrations/008-mainnet-pilot.sql', import.meta.url), 'utf8');
export function pilotBudget(report) {
  const { evidenceHash, ...payload } = report;
  assert(
    report.rebalance?.status === 'unsigned-proposal' && evidenceHash === sha256(payload),
    'Invalid mainnet rehearsal'
  );
  const h = report.hederaVault,
    e = report.ethereumMint;
  const { ethereum, hedera } = report.markets,
    { ethTrade, usdcTrade } = report.references;
  const mark = (units, market) => valueUsdMicros(units, market, ethTrade, usdcTrade);
  const cap = BigInt(rehearsalPolicy.venueUsdMicros),
    a = mark(h.reduction.existingPrincipal, hedera),
    b = mark(e.existingPrincipal, ethereum),
    add = mark(
      e.inventory.map((t) => t.required),
      ethereum
    );
  assert(
    a > 0n && b > 0n && add > 0n && a <= cap && b + add <= cap && add <= BigInt(rehearsalPolicy.moveUsdMicros),
    'Pilot exposure caps exceeded'
  );
  const sourceId = h.vault.toLowerCase() + ':' + h.reduction.serial;
  return {
    owner: 'mainnet-pilot:' + h.owner.toLowerCase(),
    capacity: String(2n * cap),
    validUntil: report.validUntil,
    valuation: evidenceHash,
    id: 'move:' + sourceId + ':' + h.reduction.nonce,
    termsHash: evidenceHash,
    amount: String(add),
    positions: [
      { venue: 'hedera:295', id: sourceId, amount: String(a) },
      { venue: 'ethereum:1', id: e.mint.from.toLowerCase() + ':' + e.tokenId, amount: String(b) },
    ],
  };
}
export async function withMainnetLedger(work) {
  const url = process.env.MAKERMIND_MAINNET_EXPOSURE_DATABASE_URL;
  assert(url, 'Set MAKERMIND_MAINNET_EXPOSURE_DATABASE_URL to the pilot ledger');
  const pool = new Pool({ connectionString: url });
  try {
    await prepareExposureStorage(pool);
    return await work(pool);
  } finally {
    await pool.end();
  }
}
export async function reservePilotIncrease(pool, report) {
  const review = report.review;
  assert(
    review?.outcome === 'OWNER_REVIEW' &&
      review.analyst?.model === DECISION_MODELS[0].model &&
      review.analyst.choice === 'SHIFT' &&
      review.analyst.executeProbability >= 0.5 &&
      review.risk?.model === RISK_OFFICER_MODEL.model &&
      review.risk.verdict === 'APPROVE' &&
      review.risk.evidenceMatch >= 0.5 &&
      review.risk.executionSafe >= 0.5 &&
      review.risk.policyBreach < 0.5 &&
      review.verdict?.status === 'APPROVE' &&
      BigInt(report.quant?.usdMicros?.versusHold ?? 0) > 0n,
    'Positive Quant and independent risk review required to reserve'
  );
  const b = pilotBudget(report);
  return transaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext('mainnet-pilot-enrolment'))");
    await db.query(schema);
    await db.query(
      'INSERT INTO exposure_mandate(owner_id,capacity,valuation_id,valid_until) VALUES($1,$2,$3,to_timestamp($4)) ON CONFLICT DO NOTHING',
      [b.owner, b.capacity, b.valuation, b.validUntil]
    );
    const {
      rows: [mandate],
    } = await db.query(
      'SELECT *, clock_timestamp()<to_timestamp($2) AS fresh FROM exposure_mandate WHERE owner_id=$1 FOR UPDATE',
      [b.owner, b.validUntil]
    );
    assert(
      mandate.fresh && BigInt(mandate.capacity) === BigInt(b.capacity),
      'Expired rehearsal or changed pilot capacity'
    );
    const { rows } = await db.query("SELECT * FROM exposure_entry WHERE owner_id=$1 AND state<>'closed'", [b.owner]);
    const previous = rows.find((e) => e.action_id === b.id);
    if (previous) {
      assert(
        previous.terms_hash === b.termsHash && previous.state === 'reserved',
        'Move already bound to a different rehearsal or submitted'
      );
      return { id: b.id, state: previous.state, amount: b.amount };
    }
    assert(
      rows.every(
        (row) => row.state === 'live' && b.positions.some((p) => p.id === row.action_id && p.venue === row.venue)
      ),
      'Outstanding exposure or a different position pair requires reconciliation'
    );
    const {
      rows: [done],
    } = await db.query('SELECT state FROM exposure_entry WHERE owner_id=$1 AND action_id=$2', [b.owner, b.id]);
    assert(!done, 'This reduction nonce has already been reconciled');
    await db.query('UPDATE exposure_mandate SET valuation_id=$2,valid_until=to_timestamp($3) WHERE owner_id=$1', [
      b.owner,
      b.valuation,
      b.validUntil,
    ]);
    for (const p of b.positions)
      await db.query(
        `INSERT INTO exposure_entry(owner_id,action_id,venue,kind,state,valuation_id,original_amount,amount)
      VALUES($1,$2,$3,'position','live',$4,$5,$5) ON CONFLICT(owner_id,action_id) DO UPDATE SET amount=EXCLUDED.amount,valuation_id=EXCLUDED.valuation_id,state='live'`,
        [b.owner, p.id, p.venue, b.valuation, p.amount]
      );
    await db.query(
      `INSERT INTO exposure_entry(owner_id,action_id,venue,kind,state,valuation_id,original_amount,amount,terms_hash)
      VALUES($1,$2,'ethereum:1','position','reserved',$3,$4,$4,$5)`,
      [b.owner, b.id, b.valuation, b.amount, b.termsHash]
    );
    await db.query('INSERT INTO mainnet_pilot_reservation(owner_id,action_id,report) VALUES($1,$2,$3)', [
      b.owner,
      b.id,
      report,
    ]);
    return { id: b.id, state: 'reserved', amount: b.amount };
  });
}

export async function recoverPilotReservation(pool, owner, id) {
  const {
    rows: [row],
  } = await pool.query('SELECT report FROM mainnet_pilot_reservation WHERE owner_id=$1 AND action_id=$2', [owner, id]);
  assert(row && row.report.evidenceHash === pilotBudget(row.report).termsHash, 'Pilot reservation unavailable');
  return row.report;
}
