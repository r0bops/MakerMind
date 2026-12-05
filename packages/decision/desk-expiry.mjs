export function deskExpiryMillis(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) {
    return new Date(Math.round(Number(value) * 1000)).getTime();
  }
  return typeof value === 'string' ? Date.parse(value) : NaN;
}

export function deskExpiryIso(value) {
  const millis = deskExpiryMillis(value);
  return Number.isFinite(millis) ? new Date(millis).toISOString() : null;
}
