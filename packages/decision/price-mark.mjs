const BASIS_POINTS = 10_000n;
const DECIMAL_UNITS = /^\d+$/;

export function tokenUnits(value, name) {
  if (typeof value !== 'string' || !DECIMAL_UNITS.test(value)) {
    throw new Error(`${name} must be a decimal string in base units`);
  }
  return BigInt(value);
}

export function validatePriceMark({ mark, reference, decisionAt, policy }) {
  if (!Number.isSafeInteger(decisionAt) || !Number.isSafeInteger(policy.maxAgeSeconds) ||
      !Number.isSafeInteger(policy.maxDivergenceBps) || policy.maxAgeSeconds < 0 || policy.maxDivergenceBps < 0) {
    throw new Error('Invalid price mark policy or decision time');
  }
  if (!mark || mark.source !== policy.source || !mark.snapshot || mark.decimals !== policy.decimals ||
      !Number.isSafeInteger(mark.observedAt)) return { valid: false, reason: 'INVALID_MARK_METADATA' };
  const ageSeconds = decisionAt - mark.observedAt;
  if (ageSeconds < 0 || ageSeconds > policy.maxAgeSeconds) return { valid: false, reason: 'MARK_AGE', ageSeconds };
  if (!reference?.source || reference.source === mark.source || !reference.snapshot ||
      reference.decimals !== policy.decimals || !Number.isSafeInteger(reference.observedAt)) {
    return { valid: false, reason: 'MISSING_REFERENCE' };
  }
  const referenceAge = decisionAt - reference.observedAt;
  if (referenceAge < 0 || referenceAge > policy.maxAgeSeconds) return { valid: false, reason: 'REFERENCE_AGE' };

  if (typeof mark.priceBaseUnits !== 'string' || !DECIMAL_UNITS.test(mark.priceBaseUnits) ||
      typeof reference.priceBaseUnits !== 'string' || !DECIMAL_UNITS.test(reference.priceBaseUnits)) {
    return { valid: false, reason: 'INVALID_PRICE_UNITS' };
  }
  const value = tokenUnits(mark.priceBaseUnits, 'mark.priceBaseUnits');
  const referenceValue = tokenUnits(reference.priceBaseUnits, 'reference.priceBaseUnits');
  if (value === 0n || referenceValue === 0n) return { valid: false, reason: 'NON_POSITIVE_PRICE' };
  const difference = value >= referenceValue ? value - referenceValue : referenceValue - value;
  const divergence = difference * BASIS_POINTS;
  const divergenceBps = (divergence / referenceValue).toString();
  if (divergence > referenceValue * BigInt(policy.maxDivergenceBps)) {
    return { valid: false, reason: 'MARK_DIVERGENCE', ageSeconds, divergenceBps };
  }
  return { valid: true, reason: null, ageSeconds, divergenceBps };
}
