import { canonical, sha256 } from './trail.mjs';
import { verifyHederaScoreRecord } from './hedera-score-record.mjs';

// Keep each signed HCS envelope within the one-message limit. When the full explanation
// will not fit, its digest still binds both messages to the complete saved decision.
export function readOnlyAuditPayload(decision, context, type, payload) {
  const { version, sha256: fingerprint, commit } = decision.quant ?? {};
  if (!['HOLD', 'ESCALATE'].includes(decision.outcome) || !['PROPOSAL', 'RISK_VERDICT'].includes(type)) {
    throw new Error('Expected a read-only decision with a reproducible Quant revision');
  }
  const check = verifyHederaScoreRecord(decision);
  if (!check.verified) throw new Error(check.failures.join('; '));
  const provenance = { quant: [version, fingerprint, commit], decisionHash: sha256(decision) };
  const full = { ...payload, ...provenance };
  const size = data => Buffer.byteLength(canonical({ ...context, type, payload: data, signature: '0'.repeat(128) }));
  if (size(full) <= 1024) return full;
  const compact = type === 'RISK_VERDICT'
    ? { ...provenance, verdict: payload.verdict, selected: decision.outcome, settlement: 'NONE' }
    : { ...provenance, action: decision.outcome, asset: payload.asset, scores: (decision.candidates ?? [])
      .filter(item => item.score != null).map(item => [item.id, item.score]) };
  if (size(compact) > 1024) throw new Error('The scored decision exceeds one HCS message');
  return compact;
}
