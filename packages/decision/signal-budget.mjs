import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tokenUnits } from './price-mark.mjs';
import { transaction } from './postgres.mjs';

const schema = (() => {
  const candidates = [join(process.cwd(), 'migrations', '002-signal-budget.sql'),
    join(process.cwd(), '..', 'decision', 'migrations', '002-signal-budget.sql'),
    join(process.cwd(), 'packages', 'decision', 'migrations', '002-signal-budget.sql'),
    join(process.env.MAKERMIND_DECISION_ROOT ?? '', 'migrations', '002-signal-budget.sql')];
  const found = candidates.find((path) => path && existsSync(path));
  if (!found) throw new Error('Signal budget migration was not found');
  return readFileSync(found, 'utf8');
})();
const assert = (condition, message) => { if (!condition) throw new Error(message); };

export function prepareSignalStorage(pool) {
  return pool.query(schema);
}

export async function initializeSignalBudget(pool, buyer, maxTinybars) {
  tokenUnits(maxTinybars, 'maximum signal spend');
  await prepareSignalStorage(pool);
  await transaction(pool, async (client) => {
    await client.query('INSERT INTO signal_budget VALUES ($1, $2) ON CONFLICT DO NOTHING', [buyer, maxTinybars]);
    const { rows: [budget] } = await client.query('SELECT max_tinybars FROM signal_budget WHERE buyer = $1 FOR UPDATE', [buyer]);
    assert(BigInt(budget.max_tinybars) === BigInt(maxTinybars), 'Configured budget differs from stored limit');
  });
}

export async function readSignalBudget(client, buyer) {
  const { rows: [budget] } = await client.query(
    `SELECT b.max_tinybars AS limit, COALESCE(SUM(p.amount), 0) AS allocated,
       COALESCE(SUM(p.amount) FILTER (WHERE p.status='settled'), 0) AS settled
     FROM signal_budget b LEFT JOIN signal_purchase p ON b.buyer=p.buyer WHERE b.buyer=$1 GROUP BY b.buyer`, [buyer],
  );
  assert(budget, 'Signal spending limit is required');
  return { ...budget, available: (BigInt(budget.limit) - BigInt(budget.allocated)).toString() };
}

export async function reserveSignalSpend(pool, { buyer, resource, amount, merchant, decisionId = null, checkOnly = false }) {
  const price = tokenUnits(amount, 'signal price');
  assert(decisionId === null || /^desk:[a-f0-9]{64}$/.test(decisionId), 'Invalid signal decision ID');
  assert(price > 0n && resource && merchant, 'Invalid signal purchase');
  return transaction(pool, async (client) => {
    const lock = await client.query('SELECT 1 FROM signal_budget WHERE buyer=$1 FOR UPDATE', [buyer]);
    assert(lock.rowCount === 1, 'Unknown signal spending budget');
    const { rows: [existing] } = await client.query('SELECT * FROM signal_purchase WHERE buyer=$1 AND resource=$2', [buyer, resource]);
    if (existing) {
      assert(BigInt(existing.amount) === price && existing.merchant === merchant, 'The reserved signal terms changed');
      assert(existing.decision_id === decisionId, 'The signal reservation belongs to a different decision');
      return checkOnly ? { accepted: true, signNow: false } : { accepted: true, signNow: false, ...existing };
    }
    const budget = await readSignalBudget(client, buyer);
    if (price > BigInt(budget.available)) return { accepted: false, reason: 'SIGNAL_BUDGET_EXHAUSTED' };
    if (checkOnly) return { accepted: true, signNow: false };
    await client.query("INSERT INTO signal_purchase(buyer,resource,amount,merchant,decision_id,status) VALUES($1,$2,$3,$4,$5,'signing')",
      [buyer, resource, amount, merchant, decisionId]);
    return { accepted: true, signNow: true };
  });
}

export async function journalSignedSignalPayment(pool, { buyer, resource, payload, transactionId }) {
  const result = await pool.query(
    "UPDATE signal_purchase SET status='signed', payload=$3, transaction_id=$4 WHERE buyer=$1 AND resource=$2 AND status='signing'",
    [buyer, resource, payload, transactionId],
  );
  assert(result.rowCount === 1, 'Signal signature requires a fresh reservation');
}

// Only the creating worker may release a claim after its local signer failed to return a payload.
export async function abandonUnpreparedSignalPayment(pool, { buyer, resource }) {
  await pool.query("DELETE FROM signal_purchase WHERE buyer=$1 AND resource=$2 AND status='signing' AND payload IS NULL",
    [buyer, resource]);
}

export async function confirmSignalSpend(pool, { buyer, resource, settlement, transactionId, observation = null }) {
  const result = await pool.query(
    `UPDATE signal_purchase SET status='settled', settlement=$3, signal_observation=COALESCE(signal_observation,$5::jsonb)
      WHERE buyer=$1 AND resource=$2 AND transaction_id=$4 AND status IN ('signed','settled')
      AND ($5::jsonb IS NULL OR signal_observation IS NULL OR signal_observation=$5::jsonb)`,
    [buyer, resource, settlement, transactionId, observation],
  );
  assert(result.rowCount === 1, 'Received payment does not match the journaled transaction');
}
