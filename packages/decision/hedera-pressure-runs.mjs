// Only the dedicated testnet trader may sign. PostgreSQL reserves the run and its
// transaction ID before broadcast, including when two dashboard replicas receive a click.
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { Client, PrivateKey, Transaction } from '@hiero-ledger/sdk';
import { VERIFIED_MARKET as market, hederaAddress } from './hedera-market.mjs';
import { simulateMarketPressure } from './hedera-market-pressure.mjs';
import { localSwap } from './hedera-demo.mjs';
import { clientFor, execute, mirror, txRecord } from './testnet-market-replay.mjs';

export const createRuns = `CREATE TABLE IF NOT EXISTS hedera_pressure_runs (
  block bigint PRIMARY KEY, bps integer NOT NULL, tx_id text UNIQUE NOT NULL,
  signed_bytes bytea NOT NULL, quote jsonb NOT NULL, result jsonb
)`;

export function pressureEnabled() {
  const count = Number(process.env.MAKERMIND_PRESSURE_MAX_TRADES);
  return Number.isSafeInteger(count) && count > 0 && !!process.env.MAKERMIND_PRESSURE_TRADER_KEY && !!process.env.MAKERMIND_PRESSURE_DATABASE_URL;
}

function fail(message, status = 409) {
  throw Object.assign(new Error(message), { status });
}

let pool;
function database() {
  if (!process.env.MAKERMIND_PRESSURE_DATABASE_URL) fail('The funded trader journal is offline.', 503);
  return pool ??= new Pool({ connectionString: process.env.MAKERMIND_PRESSURE_DATABASE_URL, max: 4, connectionTimeoutMillis: 3000, allowExitOnIdle: true });
}

export async function confirmedBuy(receipt, quote, read = simulateMarketPressure) {
  const trade = localSwap(receipt);
  if (quote.calldata !== receipt.function_parameters || ![market.trader.wallet, hederaAddress(market.trader.account)].includes(trade.sender?.toLowerCase()) ||
      trade.input.token !== market.quote.symbol || trade.output.token !== market.base.symbol ||
      !Number.isFinite(Number(trade.input.amount)) || Number(trade.input.amount) > Number(quote.quotedInput) ||
      BigInt(trade.block) < BigInt(quote.block)) throw new Error('Receipt does not match the funded buy.');
  const after = await read(0, trade.block);
  return { status: 'confirmed', hash: trade.hash, url: trade.url, before: quote.before, beforeBlock: quote.block,
    target: quote.target, executionPrice: trade.price, price: after.before, block: after.block,
    observedAt: after.observedAt, inventory: after.inventoryBefore, amountIn: trade.input.amount, amountOut: trade.output.amount };
}

async function reconcile(row, db = database()) {
  if (row.result) return row.result;
  const pending = { status: 'pending', txId: row.tx_id, block: row.quote.block, bps: row.bps, canRetry: row.quote.deadline > Date.now() / 1000 };
  const receipt = await txRecord(row.tx_id);
  let expired = false;
  if (!receipt) {
    const validStart = Number(row.tx_id.split('@')[1]);
    if (Date.now() / 1000 < validStart + 240) return pending;
    // Confirm the mirror has indexed beyond the native transaction validity window.
    const tip = await mirror('blocks?order=desc&limit=1');
    if (!(Number(tip?.blocks?.[0]?.timestamp?.to) > validStart + 240)) return pending;
    const native = await mirror('transactions/' + row.tx_id.replace('@', '-').replace(/\.(\d{9})$/, '-$1'));
    if (native?.transactions?.some(tx => tx.result === 'SUCCESS')) return pending;
    expired = true;
  }
  const result = expired ? { status: 'failed', txId: row.tx_id, reason: 'No successful transaction by expiry' } : receipt.result === 'SUCCESS' ? { ...await confirmedBuy(receipt, row.quote), txId: row.tx_id, evaluationRequestId: randomUUID() } :
    { status: 'failed', txId: row.tx_id, reason: receipt.result };
  // The first reconciler reserves the evaluation ID. Concurrent callers return that same receipt.
  const saved = await db.query('UPDATE hedera_pressure_runs SET result=COALESCE(result,$1) WHERE tx_id=$2 RETURNING result', [result, row.tx_id]);
  return saved.rows[0].result;
}

export async function pressureStatus(block) {
  const { rows } = await database().query('SELECT * FROM hedera_pressure_runs WHERE block=$1', [block]);
  if (!rows.length) return { status: 'unsubmitted' };
  return reconcile(rows[0]);
}

export async function submitPressure(block, bps) {
  if (!pressureEnabled()) fail('Testnet trading needs a funded trader key, journal and operator-set trade budget.', 503);
  const key = PrivateKey.fromStringECDSA(process.env.MAKERMIND_PRESSURE_TRADER_KEY.replace(/^0x/, ''));
  if ('0x' + key.publicKey.toEvmAddress().toLowerCase().replace(/^0x/, '') !== market.trader.wallet) fail('The configured key must match the dedicated testnet trader.', 503);
  const client = clientFor(market.trader.account, key);
  try {
    const db = await database().connect();
    let row;
    try {
      await db.query('BEGIN');
      await db.query("SELECT pg_advisory_xact_lock(hashtext('makermind:hedera-pressure'))");
      row = (await db.query('SELECT * FROM hedera_pressure_runs WHERE block=$1', [block])).rows[0];
      if (row && row.bps !== bps) fail('Another buy already reserved this quote block. Refresh the quote.');
      if (!row) {
        const pending = (await db.query('SELECT * FROM hedera_pressure_runs WHERE result IS NULL LIMIT 1')).rows[0];
        if (pending) {
          const previous = await reconcile(pending, db);
          if (previous.status === 'pending') fail('A previous buy is awaiting confirmation. Check its receipt before trading again.');
        }
        const { rows } = await db.query('SELECT count(*) AS runs FROM hedera_pressure_runs');
        if (Number(rows[0].runs) >= Number(process.env.MAKERMIND_PRESSURE_MAX_TRADES)) fail('The configured demo trade budget has been used.');
        const [review, current] = await Promise.all([simulateMarketPressure(bps, block, true), simulateMarketPressure(0)]);
        if (review.before !== current.before) fail('The pool moved. Refresh the quote before trading.');
        const quote = review;
        const frozen = execute(market.venue.router, quote.calldata, 2_600_000, 6).setRegenerateTransactionId(false).freezeWith(client);
        const signed = await frozen.sign(key);
        row = (await db.query(`INSERT INTO hedera_pressure_runs(block,bps,tx_id,signed_bytes,quote) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
          [block, bps, signed.transactionId.toString(), Buffer.from(signed.toBytes()), quote])).rows[0];
      }
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally { db.release(); }
    if (row.result) return row.result;
    if (row.quote.deadline > Date.now() / 1000) {
      // Replaying exactly the journaled bytes preserves the Hedera transaction ID.
      const relay = Client.forTestnet().setRequestTimeout(30_000).setMaxAttempts(3);
      try {
        await Transaction.fromBytes(row.signed_bytes).execute(relay);
      } catch {
        // Consensus may already have accepted these bytes.
      } finally {
        relay.close();
      }
    }
    return reconcile(row);
  } finally { client.close(); }
}
