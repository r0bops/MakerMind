import { Pool } from 'pg';
import { AccountId, Client, Hbar, PrivateKey, Transaction, TransferTransaction } from '@hiero-ledger/sdk';
import { getAddress, verifyMessage } from 'ethers';
import market from './fixtures/hedera-depeg-market-run.json' with { type: 'json' };
import { judgeClaimMessage, starter } from './starter-grant.mjs';
import { mirror } from './testnet-market-replay.mjs';

export const createJudgeClaims = `CREATE TABLE IF NOT EXISTS judge_wallet_claims (
  invite text PRIMARY KEY, address text NOT NULL UNIQUE, tx_id text NOT NULL UNIQUE,
  signed_bytes bytea NOT NULL, funded boolean NOT NULL DEFAULT false
)`;

function reject(message, status) { throw Object.assign(new Error(message), { status }); }

export function authenticateClaim(body) {
  try {
    const address = getAddress(body.address);
    if (verifyMessage(judgeClaimMessage(address), body.signature) === address) return address;
  } catch { /* Invalid wallet proof. */ }
  reject('Sign the starter grant request with the receiving wallet.', 403);
}

export function makeGrant(sponsor, address) {
  const destination = AccountId.fromEvmAddress(0, 0, address);
  const tx = new TransferTransaction().setRegenerateTransactionId(false).setMaxTransactionFee(new Hbar(5))
    .addHbarTransfer(sponsor, new Hbar(-starter.hbar)).addHbarTransfer(destination, new Hbar(starter.hbar));
  for (const id of [market.base, market.quote]) {
    tx.addTokenTransfer(id, sponsor, -starter.tokens * 1e6).addTokenTransfer(id, destination, starter.tokens * 1e6);
  }
  return tx;
}

// Commit the signed transfer before broadcast. Concurrent requests and restarted
// servers can submit only the same transaction ID for a given wallet.
export async function reserveClaim(pool, address, prepare) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['judge:' + address]);
    let row = (await db.query('SELECT * FROM judge_wallet_claims WHERE address=$1', [address])).rows[0];
    if (!row) {
      const signed = await prepare();
      // Older ledgers require the original primary key. New rows use the
      // recipient address there as well; existing claims are found by address.
      row = (await db.query(`INSERT INTO judge_wallet_claims(invite,address,tx_id,signed_bytes)
        VALUES ($1,$1,$2,$3) RETURNING *`, [address, signed.transactionId.toString(), Buffer.from(signed.toBytes())])).rows[0];
    }
    await db.query('COMMIT');
    return row;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally { db.release(); }
}

let pool;
export async function claimWallet(body) {
  const env = process.env;
  const address = authenticateClaim(body);
  if (!env.MAKERMIND_JUDGE_DATABASE_URL || !env.MAKERMIND_JUDGE_SPONSOR_ID || !env.MAKERMIND_JUDGE_SPONSOR_KEY)
    reject('The judge funding sponsor is offline.', 503);
  pool ??= new Pool({ connectionString: env.MAKERMIND_JUDGE_DATABASE_URL, max: 4, connectionTimeoutMillis: 4000 });
  const client = Client.forTestnet().setRequestTimeout(8000).setMaxAttempts(2);
  try {
    const row = await reserveClaim(pool, address, async () => {
      const key = PrivateKey.fromStringECDSA(env.MAKERMIND_JUDGE_SPONSOR_KEY.replace(/^0x/, ''));
      client.setOperator(env.MAKERMIND_JUDGE_SPONSOR_ID, key);
      return makeGrant(client.operatorAccountId, address).freezeWith(client).sign(key);
    });
    const id = row.tx_id.replace('@', '-').replace(/\.(\d{9})$/, '-$1');
    const result = { address, receipt: 'https://hashscan.io/testnet/transaction/' + id };
    if (row.funded) return { ...result, status: 'funded' };
    const valid = Date.now() / 1000 < Number(row.tx_id.split('@')[1]) + 120;
    const lookup = async () => (await mirror('transactions/' + id))?.transactions?.find(tx =>
      tx.nonce === 0 && !tx.scheduled && tx.result !== 'DUPLICATE_TRANSACTION');
    let tx = await lookup();
    if (!tx && valid) {
      try { await Transaction.fromBytes(row.signed_bytes).execute(client); } catch { /* Reconcile the reserved ID. */ }
      tx = await lookup();
    }
    if (tx?.result === 'SUCCESS') {
      await pool.query('UPDATE judge_wallet_claims SET funded=true WHERE address=$1', [address]);
      return { ...result, status: 'funded' };
    }
    if (tx) return { ...result, status: 'failed', reason: tx.result };
    return { ...result, status: valid ? 'pending' : 'unconfirmed' };
  } finally { client.close(); }
}
