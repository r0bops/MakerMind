// Owner-side store for encrypted decision records. On mainnet the decision is
// encrypted and only its commitment goes to Hedera (see trail.mjs), so the
// ciphertext has to be kept for the owner. It is useless without the owner's
// record key. On testnet records are public and nothing is stored.
import { appendFileSync, closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname } from 'node:path';
import { openPayload, sha256, verifyDisclosure } from './trail.mjs';

export const recordStorePath = () => process.env.MAKERMIND_RECORD_STORE ?? '.agent/sealed-records.jsonl';

// Call before the message is broadcast, so a crash after submission cannot
// lose the only copy. Returns false for a public record.
export function saveSealedRecord(message, { topic, sequence } = {}, path = recordStorePath()) {
  if (message?.payload?.sealed !== true) return false;
  if (!message.sealed || sha256(message.sealed) !== message.payload.cipherHash) {
    throw new Error('Missing or mismatched owner ciphertext before publication');
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const row = { topic: topic ?? null, sequence: sequence ?? null, type: message.type,
    vault: message.vault ?? null, cipherHash: message.payload.cipherHash, sealed: message.sealed };
  const fd = openSync(path, 'a+', 0o600);
  try {
    // A crash can leave a partial last line. Start the next record on its own line.
    const size = fstatSync(fd).size;
    const last = Buffer.alloc(1);
    if (size) readSync(fd, last, 0, 1, size - 1);
    appendFileSync(fd, (size && last[0] !== 10 ? '\n' : '') + JSON.stringify(row) + '\n');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return true;
}

export function findSealedRecord(cipherHash, path = recordStorePath()) {
  if (!existsSync(path)) return null;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row?.cipherHash === cipherHash && row.sealed && sha256(row.sealed) === cipherHash) return row.sealed;
  }
  return null;
}

// Owner: read a published record back in clear text. The returned disclosure
// (payload and salt) is what the owner hands to an auditor or counterparty.
export function openPublishedRecord(message, { recordKey = process.env.MAKERMIND_RECORD_KEY, path = recordStorePath() } = {}) {
  if (message?.payload?.sealed !== true) return { message, disclosure: null };
  const sealed = findSealedRecord(message.payload.cipherHash, path);
  if (!sealed) throw new Error('The encrypted record for this message is not in the owner store');
  const disclosure = openPayload(sealed, recordKey, message.payload);
  return { message: { ...message, payload: disclosure.payload }, disclosure };
}

// Anyone: check a disclosed decision against the signed message on Hedera.
export const verifyPublishedDisclosure = (message, disclosure) => verifyDisclosure(disclosure, message.payload);
