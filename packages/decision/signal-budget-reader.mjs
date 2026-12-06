import { Pool } from 'pg';

export function openSignalBudgetReader(connectionString, buyer, merchant) {
  const pool = new Pool({ connectionString, max: 2, connectionTimeoutMillis: 2000, statement_timeout: 3000, allowExitOnIdle: true });
  return async () => {
    const { rows: [budget] } = await pool.query(`
      SELECT b.max_tinybars AS limit,
        COALESCE(SUM(p.amount) FILTER (WHERE p.status='settled'), 0) AS settled,
        COALESCE(jsonb_agg(jsonb_build_object('transaction', p.transaction_id, 'decisionId', to_jsonb(p)->>'decision_id', 'resource', p.resource, 'amount', p.amount::text,
          'observation', to_jsonb(p)->'signal_observation'))
          FILTER (WHERE p.status='settled' AND p.merchant=$2), '[]'::jsonb) AS payments
      FROM signal_budget b LEFT JOIN signal_purchase p ON b.buyer=p.buyer WHERE b.buyer=$1 GROUP BY b.buyer`, [buyer, merchant]);
    return budget ?? null;
  };
}
