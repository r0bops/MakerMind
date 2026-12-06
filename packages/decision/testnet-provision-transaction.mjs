// Resume a single provisioning operation under its original Hedera ID.
// Older journals contain just an ID (plain text or a JSON string).
import { createHash, randomUUID } from 'node:crypto';
import { linkSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { AccountId, Status, TransactionId, TransactionReceiptQuery } from '@hiero-ledger/sdk';
import { historicalProvisionReceipt } from './testnet-provision-receipt.mjs';

const digest = tx => createHash('sha256').update(tx.toBytes()).digest('hex');
const receipt = (client, id) => new TransactionReceiptQuery().setTransactionId(id).execute(client);

function readJournal(path) {
  try {
    const text = readFileSync(path, 'utf8').trim();
    return /^0\.0\.\d+@\d+\.\d+$/.test(text) ? text : JSON.parse(text);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

function persist(path, record) {
  const temporary = path + '.' + randomUUID();
  writeFileSync(temporary, JSON.stringify(record) + '\n', { mode: 0o600, flag: 'wx', flush: true });
  try { linkSync(temporary, path); } finally { unlinkSync(temporary); }
}

export async function sendProvisionTransaction(client, path, tx, {
  historical = historicalProvisionReceipt, submit = (client, tx) => tx.execute(client),
  getReceipt = receipt, now = Date.now, journalKind = 'hedera-testnet-provision',
} = {}) {
  const payer = client.operatorAccountId.toString();
  const saved = readJournal(path);
  let txId;
  tx.setRegenerateTransactionId(false);
  if (saved === undefined) {
    tx.freezeWith(client);
    txId = tx.transactionId.toString();
    persist(path, { kind: journalKind, txId, nodes: tx.nodeAccountIds.map(String), digest: digest(tx) });
  } else {
    const legacy = typeof saved === 'string';
    txId = legacy ? saved : saved?.txId;
    const id = TransactionId.fromString(txId);
    if (id.accountId.toString() !== payer || id.scheduled || id.nonce) throw new Error('Unexpected provisioning transaction ID');
    if (!legacy) {
      if (saved.kind !== journalKind) throw new Error('Invalid provisioning journal');
      tx.setTransactionId(id).setNodeAccountIds(saved.nodes.map(node => AccountId.fromString(node))).freezeWith(client);
      if (digest(tx) !== saved.digest) throw new Error('Provisioning terms differ from the journal');
    }
    const settled = await historical(txId, payer, tx);
    if (settled) return settled;
    const expiresAt = Number(id.validStart.seconds) + tx.transactionValidDuration;
    if (legacy || Math.floor(now() / 1000) >= expiresAt) return getReceipt(client, txId);
  }
  try { await submit(client, tx); }
  catch (error) { if (error.status !== Status.DuplicateTransaction) throw error; }
  return getReceipt(client, txId);
}
