import { Pool } from 'pg';

export function openBridgeActivityReader(connectionString, owner) {
  const pool = new Pool({ connectionString, max: 2, connectionTimeoutMillis: 2000, statement_timeout: 3000, allowExitOnIdle: true });
  return async (cursor) => {
    const { rows } = await pool.query(`
      SELECT sequence::text, status, observed_at, payload FROM (
        SELECT sequence, status, observed_at, payload FROM bridge_activity
        WHERE owner_id = $1 AND ($2::bigint IS NULL OR sequence > $2)
        ORDER BY CASE WHEN $2::bigint IS NULL THEN sequence END DESC, sequence ASC
        LIMIT 100
      ) AS page ORDER BY page.sequence ASC`, [owner, cursor]);
    return rows;
  };
}

export function openVenueShiftActivityReader(connectionString, owner) {
  const pool = new Pool({ connectionString, max: 2, connectionTimeoutMillis: 2000, statement_timeout: 3000, allowExitOnIdle: true });
  return async (cursor) => {
    const { rows } = await pool.query(`
      SELECT sequence::text, observed_at, payload FROM (
        SELECT sequence, observed_at, payload FROM venue_shift_activity
        WHERE owner_id = $1 AND ($2::bigint IS NULL OR sequence > $2)
        ORDER BY CASE WHEN $2::bigint IS NULL THEN sequence END DESC, sequence ASC
        LIMIT 100
      ) AS page ORDER BY page.sequence ASC`, [owner, cursor]);
    return rows;
  };
}
