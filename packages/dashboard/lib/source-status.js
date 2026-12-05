const COMPLETE_SOURCE_STATUSES = new Set(['live', 'verified', 'empty']);

/**
 * Fold the source descriptors and funded-position reads into one snapshot status.
 * A cached, stale, missing, or mismatched read makes the snapshot partial; it is
 * only fully live when every required read is complete. An unavailable snapshot
 * means every required read failed, not that one read did.
 */
export function aggregateSourceStatus(descriptors = {}, positions = []) {
  const statuses = [
    ...Object.values(descriptors).map((descriptor) => descriptor?.status ?? 'unavailable'),
    ...positions.map((position) => position?.status ?? 'unavailable'),
  ];
  if (statuses.length === 0) return 'unavailable';
  if (statuses.every((status) => COMPLETE_SOURCE_STATUSES.has(status))) return 'live';
  if (statuses.every((status) => status === 'unavailable')) return 'unavailable';
  return 'partial';
}

/** The observation time belongs to the underlying chain read, not the request. */
export function chainObservedAt(chainBody) {
  if (chainBody?.source?.observedAt) return chainBody.source.observedAt;
  if (chainBody?.at == null) return null;
  const at = Number(chainBody.at);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}
