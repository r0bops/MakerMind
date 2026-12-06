// Price settled Analyst purchases at consensus. A replay payment is a real
// expense, but only a decision bound to this vault and NFT counts against it.
import { Pool } from 'pg';
import { verifySnapshotDigest } from './decision-snapshot.mjs';
import { marketDigest } from './hedera-market.mjs';
import { SIGNAL_BUYER, SIGNAL_MERCHANT, validateSignalTransfer } from './signal-receipt.mjs';
import replaySignal from './fixtures/hedera-x402-signal-run.json' with { type: 'json' };
import replayMarket from './fixtures/hedera-x402-market-signal-run.json' with { type: 'json' };

const mirror = 'https://testnet.mirrornode.hedera.com/api/v1';
const recorded = [replaySignal, replayMarket].map(run => run.first.payment);
const timestamp = /^\d{10}\.\d{9}$/;
const nativeId = /^0\.0\.\d+-\d{10}-\d{9}$/;

function microUsd(amount, at, rates) {
  if (!timestamp.test(at) || !timestamp.test(rates?.timestamp) || rates.timestamp > at) {
    throw new Error('No historical exchange rate at payment consensus');
  }
  const second = Number(at.slice(0, 10));
  const rate = [rates.current_rate, rates.next_rate].find(r => Number.isSafeInteger(r?.expiration_time) && second < r.expiration_time);
  if (![rate?.cent_equivalent, rate?.hbar_equivalent].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error('The payment has no valid HBAR conversion');
  }
  const denominator = BigInt(rate.hbar_equivalent) * 10000n;
  return (BigInt(amount) * BigInt(rate.cent_equivalent) + denominator / 2n) / denominator;
}

async function attribution(row, position, readDecision) {
  if (recorded.some(p => p.transaction === row.transaction)) {
    if (row.decisionId) throw new Error('Recorded replay payment has a conflicting decision binding');
    return 'recorded-replay';
  }
  if (!readDecision || !/^desk:[a-f0-9]{64}$/.test(row.decisionId) || !row.delivered ||
      !/^\/signals\/usdc-window\/[a-f0-9]{64}$/.test(row.resource)) return 'unassigned';
  const decision = await readDecision(row.decisionId);
  const snapshot = decision?.snapshot;
  const market = decision?.market;
  if (decision?.id !== row.decisionId || decision.coordination?.analyst !== SIGNAL_BUYER || snapshot?.decisionId !== row.decisionId || !market?.venue ||
      !verifySnapshotDigest(snapshot) || snapshot.digest !== row.snapshotDigest || marketDigest(market) !== snapshot.marketDigest ||
      market.id !== snapshot.marketId || market.vault.owner !== snapshot.owner ||
      snapshot.network !== 'hedera:testnet' || market.vault.id !== snapshot.vault || snapshot.custody?.vault !== snapshot.vault ||
      !snapshot.custody.serial || !market.venue.positionNft || snapshot.custody.nft !== market.venue.positionNft ||
      snapshot.custody.manager !== market.venue.positionManager) return 'unassigned';
  return snapshot.vault === position.vault && String(snapshot.custody.serial) === position.serial &&
    market.venue.positionNft === position.nft && market.venue.positionManager === position.manager ? 'this-position' : 'other-position';
}

export async function measurePositionDataSpend(position, { readLedger, readDecision, query }) {
  const cutoff = position?.asOf?.consensusTimestamp;
  if (!['rpc', 'cache'].includes(position?.source) || position.simulated === true || position.network?.chainId !== '296' || !timestamp.test(cutoff) || !position.vault || !position.serial || !position.nft || !position.manager) {
    throw new Error('A pinned Hedera position and consensus timestamp are required');
  }
  const ledger = readLedger ? await readLedger() : null;
  const rows = new Map(recorded.map(p => [p.transaction, p]));
  let complete = ledger != null;
  for (const p of ledger ?? []) {
    if (p.status !== 'settled') {
      complete = false;
      continue;
    }
    if (!nativeId.test(p.transaction) || !/^[1-9]\d*$/.test(p.amount) || (rows.has(p.transaction) && rows.get(p.transaction).amount !== p.amount)) {
      throw new Error('Invalid or conflicting settled signal payment');
    }
    rows.set(p.transaction, p);
  }
  const payments = [];
  let attributed = 0n, verified = 0n;
  for (const row of rows.values()) {
    const receipt = validateSignalTransfer(await query('transactions/' + row.transaction), {
      transaction: row.transaction, buyer: SIGNAL_BUYER, merchant: SIGNAL_MERCHANT, amount: row.amount,
    });
    if (!timestamp.test(receipt.timestamp)) throw new Error('Invalid payment consensus timestamp');
    if (receipt.timestamp > cutoff) continue;
    const ratePath = 'network/exchangerate?timestamp=' + receipt.timestamp;
    const cost = microUsd(row.amount, receipt.timestamp, await query(ratePath));
    const scope = await attribution(row, position, readDecision);
    if (scope === 'unassigned') complete = false;
    if (scope !== 'this-position' && scope !== 'recorded-replay') continue;
    verified += cost;
    if (scope === 'this-position') attributed += cost;
    payments.push({ transaction: row.transaction, consensusTimestamp: receipt.timestamp, amountTinybars: row.amount,
      microUsd: String(cost), scope, decisionId: row.decisionId ?? null, rateSource: mirror + '/' + ratePath });
  }
  return { status: complete ? 'reconciled' : 'partial', buyer: SIGNAL_BUYER, merchant: SIGNAL_MERCHANT,
    asOf: cutoff, vault: position.vault, nft: position.nft, serial: position.serial,
    scope: 'Public replay receipts and verified purchases for this NFT in the Analyst signal ledger',
    verifiedMicroUsd: String(verified), attributedMicroUsd: String(attributed),
    positionCostMicroUsd: complete ? String(attributed) : null, payments };
}

const recentMirrorReads = new Map();
async function queryMirror(path) {
  const cached = recentMirrorReads.get(path);
  if (cached && Date.now() < cached.expires) return cached.value;
  const r = await fetch(mirror + '/' + path, { signal: AbortSignal.timeout(5000), redirect: 'error' });
  if (!r.ok) throw new Error('Hedera payment lookup failed');
  const value = await r.json();
  if (value.current_rate || value.transactions?.some(row => row.result === 'SUCCESS' && row.nonce === 0)) {
    if (recentMirrorReads.size >= 256) recentMirrorReads.delete(recentMirrorReads.keys().next().value);
    recentMirrorReads.set(path, { value, expires: Date.now() + 300_000 });
  }
  return value;
}

let buyerPool, decisionPool, previous;
const open = connectionString => new Pool({ connectionString, max: 2, connectionTimeoutMillis: 2000, statement_timeout: 3000, allowExitOnIdle: true });

export async function readFundedDataSpend(position) {
  const key = [position?.vault, position?.nft, position?.serial, position?.asOf?.hash].join('/');
  if (previous?.key === key && Date.now() < previous.expires) return previous.report;
  if (process.env.MAKERMIND_X402_DATABASE_URL) buyerPool ??= open(process.env.MAKERMIND_X402_DATABASE_URL);
  if (process.env.MAKERMIND_DECISIONS_DATABASE_URL) decisionPool ??= open(process.env.MAKERMIND_DECISIONS_DATABASE_URL);
  const report = measurePositionDataSpend(position, {
    query: queryMirror,
    readLedger: buyerPool && (async () => {
      const { rows } = await buyerPool.query(`SELECT p.buyer,p.status,p.transaction_id AS transaction,p.amount::text,p.resource,
        p.decision_id AS "decisionId",p.signal_observation->>'snapshotDigest' AS "snapshotDigest",
        d.receipt->>'success'='true' AS delivered FROM signal_budget b LEFT JOIN signal_purchase p ON p.buyer=b.buyer AND p.merchant=$2
        LEFT JOIN signal_delivery d ON p.transaction_id=d.transaction_id AND p.resource=d.resource
        WHERE b.buyer=$1`, [SIGNAL_BUYER, SIGNAL_MERCHANT]);
      return rows.length ? rows.filter(row => row.buyer) : null;
    }),
    readDecision: decisionPool && (async id => {
      const { rows: [decision] } = await decisionPool.query(
        "SELECT id,snapshot,coordination,proposal->'market' AS market FROM desk_decision WHERE id=$1", [id]);
      if (decision) return decision;
      // A veto still incurred the data charge before an execution row existed.
      const { rows: [evaluation] } = await decisionPool.query(
        "SELECT work#>'{prepared,decision}' AS decision FROM desk_evaluation WHERE decision_id=$1 AND work#>>'{prepared,decision,id}'=$1 LIMIT 1", [id]);
      return evaluation?.decision;
    }),
  }).catch(() => ({ status: 'unavailable', positionCostMicroUsd: null, reason: 'The payment evidence or ledger could not be verified.' }));
  previous = { key, report, expires: Date.now() + 30000 };
  return report;
}
