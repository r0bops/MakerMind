// Owner-side store for encrypted decision records. On mainnet the decision is
// encrypted and only its commitment goes to Hedera (see trail.mjs), so the
// ciphertext has to be kept for the owner. It is useless without the owner's
// record key. On testnet records are public and nothing is stored.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { openPayload, sha256, verifyDisclosure } from './trail.mjs';

export const recordStorePath = () => process.env.MAKERMIND_RECORD_STORE ?? '.agent/sealed-records.jsonl';

// Call before the message is broadcast, so a crash after submission cannot
// lose the only copy. Returns false for a public record.
export function saveSealedRecord(message, { topic, sequence } = {}, path = recordStorePath()) {
  if (message?.payload?.sealed !== true || !message.sealed) return false;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify({ topic: topic ?? null, sequence: sequence ?? null, type: message.type,
    vault: message.vault ?? null, cipherHash: message.payload.cipherHash, sealed: message.sealed })}\n`, { mode: 0o600 });
  return true;
}

export function findSealedRecord(cipherHash, path = recordStorePath()) {
  if (!existsSync(path)) return null;
  const rows = readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return rows.find((row) => row.cipherHash === cipherHash && sha256(row.sealed) === cipherHash)?.sealed ?? null;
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
