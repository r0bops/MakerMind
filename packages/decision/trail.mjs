import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { PublicKey } from '@hiero-ledger/sdk';

export const TRAIL_ORDER = ['PROPOSAL', 'RISK_VERDICT', 'OWNER_APPROVAL', 'EXEC_RECEIPT'];

export function canonical(value) {
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  const json = JSON.stringify(value);
  if (json === undefined) throw new Error('Audit records require JSON values');
  return json;
}

export function sha256(value) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

// Record privacy. On testnet the full decision is published in clear text, so
// it can be audited and used to tune the decision models. On mainnet the
// decision is encrypted with the owner's record key and only a signed
// commitment goes to Hedera: the record stays verifiable without exposing the
// owner's positions or strategy.
export const MAINNET = 'hedera:mainnet';
export const recordPrivacy = (context) => (context?.network === MAINNET ? 'encrypted' : 'public');

function recordKeyBytes(recordKey) {
  if (typeof recordKey !== 'string' || !/^[\da-f]{64}$/i.test(recordKey)) {
    throw new Error('MAKERMIND_RECORD_KEY must be 32 bytes of hex to publish an encrypted record');
  }
  return Buffer.from(recordKey, 'hex');
}

// The salt keeps a short, guessable payload from being recovered by hashing
// candidates. It travels inside the ciphertext.
export function commitmentFor(payload, salt) {
  return sha256({ payload, salt });
}

export function sealPayload(payload, recordKey, { salt = randomBytes(16).toString('hex'), iv = randomBytes(12) } = {}) {
  const cipher = createCipheriv('aes-256-gcm', recordKeyBytes(recordKey), iv);
  const ciphertext = Buffer.concat([cipher.update(canonical({ payload, salt })), cipher.final()]);
  const sealed = { alg: 'aes-256-gcm', iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'),
    ciphertext: ciphertext.toString('base64') };
  return { sealed, public: { sealed: true, commitment: commitmentFor(payload, salt), cipherHash: sha256(sealed) } };
}

// Decrypts a sealed payload and checks it against what was published. Throws
// if the key is wrong, the ciphertext was altered, or the commitment differs.
export function openPayload(sealed, recordKey, published) {
  if (sealed?.alg !== 'aes-256-gcm') throw new Error('Unsupported sealed record');
  const decipher = createDecipheriv('aes-256-gcm', recordKeyBytes(recordKey), Buffer.from(sealed.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'hex'));
  const { payload, salt } = JSON.parse(Buffer.concat([
    decipher.update(Buffer.from(sealed.ciphertext, 'base64')), decipher.final()]).toString());
  if (published) verifyDisclosure({ payload, salt }, published);
  return { payload, salt };
}

// Anyone can run this: given a payload and salt the owner chose to reveal, it
// confirms they are what the signed Hedera record committed to.
export function verifyDisclosure({ payload, salt }, published) {
  const expected = Buffer.from(String(published?.commitment ?? ''), 'hex');
  const actual = Buffer.from(commitmentFor(payload, salt), 'hex');
  if (published?.sealed !== true || expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new Error('The disclosed decision does not match the published commitment');
  }
  return true;
}

// On mainnet the returned message carries the encrypted record as a
// non-enumerable `sealed` property: it is not part of the signed, published
// message, and the caller stores it for the owner.
export function signRecord(context, type, payload, key, { recordKey = process.env.MAKERMIND_RECORD_KEY } = {}) {
  const encrypted = recordPrivacy(context) === 'encrypted';
  const record = encrypted ? sealPayload(payload, recordKey) : null;
  const body = { ...context, type, payload: encrypted ? record.public : payload };
  const signature = Buffer.from(key.sign(Buffer.from(canonical(body)))).toString('hex');
  const message = { ...body, signature };
  if (Buffer.byteLength(canonical(message)) > 1024) throw new Error('Audit record exceeds one HCS message');
  if (encrypted) Object.defineProperty(message, 'sealed', { value: record.sealed, enumerable: false });
  return message;
}

// Restores the readable payload of a mainnet record for its owner, so the
// trail can be checked with verifyTrail exactly as on testnet.
export function openRecord(message, sealed, recordKey = process.env.MAKERMIND_RECORD_KEY) {
  if (message?.payload?.sealed !== true) return message;
  if (sha256(sealed) !== message.payload.cipherHash) throw new Error('The encrypted record does not match the published hash');
  return { ...message, payload: openPayload(sealed, recordKey, message.payload).payload };
}

export function hasRecordSignature({ signature, ...body }, publicKey) {
  return typeof signature === 'string' && /^[\da-f]{128}$/.test(signature) &&
    publicKey.verify(Buffer.from(canonical(body)), Buffer.from(signature, 'hex'));
}

export function verifyTrail(records, context, key) {
  const publicKey = PublicKey.fromStringECDSA(key);
  if (records.length !== TRAIL_ORDER.length) throw new Error('Incomplete decision trail');
  records.forEach(({ sequence, message }, i) => {
    if (!/^\d+$/.test(sequence) || (i > 0 && BigInt(sequence) <= BigInt(records[i - 1].sequence)) ||
        message.type !== TRAIL_ORDER[i] || Object.keys(context).some((field) => message[field] !== context[field]) ||
        !hasRecordSignature(message, publicKey)) {
      throw new Error(`Invalid decision trail record at index ${i}`);
    }
  });
  const [proposal, verdict, approval, execution] = records.map(({ message }) => message.payload);
  if (proposal.action !== verdict.selected || !verdict.vetoes.some(({ reason }) => reason) ||
      approval.serial !== execution.serial || approval.units !== execution.units ||
      execution.status !== 'SUCCESS') throw new Error('Decision trail records disagree');
  return { decision: verdict.selected, vetoes: verdict.vetoes, receipt: execution.txHash };
}
