import { createHash } from 'node:crypto';
import { Pool } from 'pg';
import { AccountId, Client, Hbar, PrivateKey, Transaction, TransferTransaction } from '@hiero-ledger/sdk';
import { getAddress, verifyMessage } from 'ethers';
import market from './fixtures/hedera-depeg-market-run.json' with { type: 'json' };
import { judgeClaimMessage, starter } from './judge-invite.mjs';
import { mirror } from './testnet-market-replay.mjs';

export const createJudgeClaims = `CREATE TABLE IF NOT EXISTS judge_wallet_claims (
  invite text PRIMARY KEY, address text NOT NULL UNIQUE, tx_id text NOT NULL UNIQUE,
  signed_bytes bytea NOT NULL, funded boolean NOT NULL DEFAULT false
)`;

function reject(message, status) { throw Object.assign(new Error(message), { status }); }

export function authenticateClaim(body, digests) {
  if (!digests) reject('Judge funding has not been configured.', 503);
  if (!/^[\da-f]{64}$/.test(body?.invite ?? '')) reject('Enter your judge invitation code.', 403);
  const digest = createHash('sha256').update(body.invite).digest('hex');
  if (!digests.split(',').map(s => s.trim()).includes(digest)) reject('Unknown judge invitation.', 403);
  try {
    const address = getAddress(body.address);
    if (verifyMessage(judgeClaimMessage(digest, address), body.signature) === address) return { digest, address };
  } catch { /* Invalid wallet proof. */ }
  reject('The wallet signature did not match this invitation.', 403);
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
// servers can submit only the same transaction ID for a given invitation.
export async function reserveClaim(pool, { digest, address }, prepare) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['judge:' + digest]);
    let row = (await db.query('SELECT * FROM judge_wallet_claims WHERE invite=$1', [digest])).rows[0];
    if (row && row.address !== address) reject('This invitation already belongs to another wallet.', 409);
    if (!row) {
      const signed = await prepare();
      row = (await db.query(`INSERT INTO judge_wallet_claims(invite,address,tx_id,signed_bytes)
        VALUES ($1,$2,$3,$4) RETURNING *`, [digest, address, signed.transactionId.toString(), Buffer.from(signed.toBytes())])).rows[0];
    }
    await db.query('COMMIT');
    return row;
  } catch (error) {
    await db.query('ROLLBACK');
    if (error.code === '23505') reject('This wallet has already claimed an invitation.', 409);
    throw error;
  } finally { db.release(); }
}

let pool;
export async function claimWallet(body) {
  const env = process.env;
  const claim = authenticateClaim(body, env.MAKERMIND_JUDGE_INVITE_HASHES);
  if (!env.MAKERMIND_JUDGE_DATABASE_URL || !env.MAKERMIND_JUDGE_SPONSOR_ID || !env.MAKERMIND_JUDGE_SPONSOR_KEY)
    reject('The judge funding sponsor is offline.', 503);
  pool ??= new Pool({ connectionString: env.MAKERMIND_JUDGE_DATABASE_URL, max: 4, connectionTimeoutMillis: 4000 });
  const client = Client.forTestnet().setRequestTimeout(8000).setMaxAttempts(2);
  try {
    const row = await reserveClaim(pool, claim, async () => {
      const key = PrivateKey.fromStringECDSA(env.MAKERMIND_JUDGE_SPONSOR_KEY.replace(/^0x/, ''));
      client.setOperator(env.MAKERMIND_JUDGE_SPONSOR_ID, key);
      return makeGrant(client.operatorAccountId, claim.address).freezeWith(client).sign(key);
    });
    const id = row.tx_id.replace('@', '-').replace(/\.(\d{9})$/, '-$1');
    const result = { address: claim.address, receipt: 'https://hashscan.io/testnet/transaction/' + id };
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
      await pool.query('UPDATE judge_wallet_claims SET funded=true WHERE invite=$1', [claim.digest]);
      return { ...result, status: 'funded' };
    }
    if (tx) return { ...result, status: 'failed', reason: tx.result };
    return { ...result, status: valid ? 'pending' : 'unconfirmed' };
  } finally { client.close(); }
}
