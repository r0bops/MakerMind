// One freshness gate for the live desk decision.
//
// The approval, HCS records and ledger all bind the same decision expiry. That
// expiry is the earliest applicable evidence, action or mandate deadline, so a
// quote cannot outlive the snapshot that supports it and an owner approval
// cannot outlive the market observation. The executor runs this check before it
// claims, signs, and broadcasts; the reconciliation path is used when an
// already journaled submission is past its authorization.
import { isExecutableReferenceKind } from './hedera-market.mjs';
import { verifySnapshotDigest } from './decision-snapshot.mjs';
import { deskExpiryMillis } from './desk-expiry.mjs';

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const finite = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0;

export function decisionExpiry({ snapshot, terms, mandate, requestedExpiry } = {}) {
  const candidates = [];
  if (snapshot?.expiresAt != null) {
    assert(finite(snapshot.expiresAt), 'The snapshot has no usable expiry');
    candidates.push(Number(snapshot.expiresAt));
  }
  if (terms?.deadline != null) {
    assert(finite(terms.deadline), 'The action deadline is not a unix timestamp');
    candidates.push(Number(terms.deadline));
  }
  if (mandate?.expiry != null) {
    assert(finite(mandate.expiry), 'The mandate expiry is not a unix timestamp');
    candidates.push(Number(mandate.expiry));
  }
  if (requestedExpiry != null) {
    const millis = deskExpiryMillis(requestedExpiry);
    assert(Number.isFinite(millis), 'The requested decision expiry is invalid');
    candidates.push(Math.floor(millis / 1000));
  }
  return candidates.length ? Math.min(...candidates) : null;
}

export function inspectSnapshotFreshness(snapshot, { now = Math.floor(Date.now() / 1000), policy = snapshot?.policy } = {}) {
  const at = Number(now);
  const checks = [];
  const fail = (reason, detail) => ({ current: false, reason, detail, checks, expiresAt: snapshot?.expiresAt ?? null });
  if (!Number.isSafeInteger(at) || at <= 0) return fail('INVALID_TIME', 'A unix decision time is required');
  if (!snapshot || typeof snapshot !== 'object') return fail('SNAPSHOT_MISSING', 'No decision snapshot is attached');
  if (typeof snapshot.digest !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot.digest)) {
    return fail('SNAPSHOT_DIGEST', 'The decision snapshot has no SHA-256 digest');
  }
  try {
    if (!verifySnapshotDigest(snapshot)) return fail('SNAPSHOT_DIGEST', 'The decision snapshot digest does not reproduce');
  } catch (error) {
    return fail('SNAPSHOT_DIGEST', error.message);
  }
  checks.push('SNAPSHOT_DIGEST');
  if (snapshot.eligible !== true || snapshot.status !== 'READY' || snapshot.verdict !== 'READY') {
    return fail('SNAPSHOT_INELIGIBLE', snapshot.reason ?? 'The snapshot gate is not READY');
  }
  checks.push('SNAPSHOT_READY');
  if (!finite(snapshot.expiresAt)) return fail('SNAPSHOT_EXPIRY', 'The snapshot has no usable expiry');
  const expiresAt = Number(snapshot.expiresAt);

  const quote = snapshot.quote;
  const reference = snapshot.reference;
  const block = snapshot.decisionBlock;
  if (reference?.observationKind !== 'provider-timestamp') {
    return fail('REFERENCE_TIMESTAMP', 'The reference must carry the provider observation time');
  }
  if (quote?.deadline != null && !finite(quote.deadline)) return fail('QUOTE_EXPIRY', 'The quote deadline is invalid');
  if (quote?.deadline != null && Number(quote.deadline) <= at) return fail('QUOTE_EXPIRED', 'The executable quote has expired');
  if (quote?.observedAt != null) {
    if (!finite(quote.observedAt)) return fail('QUOTE_AGE', 'The quote observation time is invalid');
    if (Number(quote.observedAt) > at + 5) return fail('QUOTE_FUTURE', 'The quote observation is in the future');
    if (policy?.maxQuoteAgeSeconds != null && at - Number(quote.observedAt) > Number(policy.maxQuoteAgeSeconds)) {
      return fail('QUOTE_AGE', 'The executable quote is older than the decision policy allows');
    }
  }
  if (reference?.observedAt != null) {
    if (!finite(reference.observedAt)) return fail('REFERENCE_AGE', 'The reference observation time is invalid');
    if (Number(reference.observedAt) > at + 5) return fail('REFERENCE_FUTURE', 'The reference observation is in the future');
    if (policy?.maxReferenceAgeSeconds != null && at - Number(reference.observedAt) > Number(policy.maxReferenceAgeSeconds)) {
      return fail('REFERENCE_AGE', 'The independent reference is older than the decision policy allows');
    }
  }
  if (block?.timestamp != null) {
    if (!finite(block.timestamp)) return fail('BLOCK_AGE', 'The decision block timestamp is invalid');
    if (Number(block.timestamp) > at + 15) return fail('BLOCK_FUTURE', 'The decision block is in the future');
    if (policy?.maxDecisionBlockAgeSeconds != null && at - Number(block.timestamp) > Number(policy.maxDecisionBlockAgeSeconds)) {
      return fail('BLOCK_AGE', 'The decision block is older than the decision policy allows');
    }
  }
  checks.push('EVIDENCE_AGES');

  if (policy) {
    const bounds = [];
    if (quote?.deadline != null) bounds.push(Number(quote.deadline));
    if (quote?.observedAt != null && policy.maxQuoteAgeSeconds != null) {
      bounds.push(Number(quote.observedAt) + Number(policy.maxQuoteAgeSeconds));
    }
    if (reference?.observedAt != null && policy.maxReferenceAgeSeconds != null) {
      bounds.push(Number(reference.observedAt) + Number(policy.maxReferenceAgeSeconds));
    }
    if (block?.timestamp != null && policy.maxDecisionBlockAgeSeconds != null) {
      bounds.push(Number(block.timestamp) + Number(policy.maxDecisionBlockAgeSeconds));
    }
    if (bounds.length && expiresAt > Math.min(...bounds)) {
      return fail('EXPIRY_NOT_BOUND', 'The snapshot expiry is later than its earliest evidence deadline');
    }
    checks.push('EXPIRY_BOUND');
  }
  if (expiresAt <= at) return fail('SNAPSHOT_EXPIRED', 'The decision snapshot has expired');
  return {
    current: true, reason: null, detail: null, checks,
    expiresAt, remainingSeconds: expiresAt - at,
  };
}

export function inspectDecisionFreshness(decision, { now = Math.floor(Date.now() / 1000) } = {}) {
  const at = Number(now);
  const fail = (reason, detail) => ({ current: false, reason, detail });
  if (!decision) return fail('DECISION_MISSING', 'No persisted decision is available');
  if (!Number.isSafeInteger(at) || at <= 0) return fail('INVALID_TIME', 'A unix decision time is required');
  const decisionMillis = deskExpiryMillis(decision.expiresAt ?? decision.proposal?.expiresAt);
  if (!Number.isFinite(decisionMillis)) return fail('DECISION_EXPIRY', 'The decision has no usable expiry');
  if (decisionMillis <= at * 1000) return fail('DECISION_EXPIRED', 'The decision authorization has expired');
  const deadline = Number(decision.terms?.deadline);
  if (!finite(deadline)) return fail('ACTION_EXPIRY', 'The exact action has no usable deadline');
  if (deadline <= at) return fail('ACTION_EXPIRED', 'The exact action deadline has expired');
  if (decision.snapshot) {
    const snapshot = inspectSnapshotFreshness(decision.snapshot, { now: at, policy: decision.snapshot.policy });
    if (!snapshot.current) return fail(`SNAPSHOT_${snapshot.reason}`, snapshot.detail);
    if (decision.snapshotDigest && decision.snapshot.digest !== decision.snapshotDigest) {
      return fail('SNAPSHOT_DIGEST', 'The attached snapshot differs from the decision digest');
    }
    if (decision.snapshot.decisionId && decision.snapshot.decisionId !== decision.id) {
      return fail('SNAPSHOT_DECISION_ID', 'The attached snapshot names another decision');
    }
    if (decisionMillis > snapshot.expiresAt * 1000) {
      return fail('EXPIRY_NOT_BOUND', 'The decision expiry is later than the snapshot expiry');
    }
    return { current: true, reason: null, detail: null, expiresAt: Math.floor(decisionMillis / 1000),
      snapshotExpiresAt: snapshot.expiresAt, remainingSeconds: Math.floor(decisionMillis / 1000) - at };
  }
  return { current: true, reason: null, detail: null, expiresAt: Math.floor(decisionMillis / 1000),
    remainingSeconds: Math.floor(decisionMillis / 1000) - at };
}

export function assertSnapshotCurrent(snapshot, options = {}) {
  const checked = inspectSnapshotFreshness(snapshot, options);
  assert(checked.current, `${checked.reason}: ${checked.detail}`);
  return checked;
}

export function assertDecisionCurrent(decision, options = {}) {
  const checked = inspectDecisionFreshness(decision, options);
  assert(checked.current, `${checked.reason}: ${checked.detail}`);
  return checked;
}

export function assertExecutableDeskReference(snapshot) {
  assert(isExecutableReferenceKind(snapshot?.reference?.kind),
    'A mapped benchmark supports read-only decisions. Live execution needs a reference for the actual assets.');
}
