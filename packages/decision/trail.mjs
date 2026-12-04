import { createHash } from 'node:crypto';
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

export function signRecord(context, type, payload, key) {
  const body = { ...context, type, payload };
  const signature = Buffer.from(key.sign(Buffer.from(canonical(body)))).toString('hex');
  const message = { ...body, signature };
  if (Buffer.byteLength(canonical(message)) > 1024) throw new Error('Audit record exceeds one HCS message');
  return message;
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
