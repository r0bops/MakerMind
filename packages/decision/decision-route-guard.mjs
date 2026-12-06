// Bounds for the public, wallet-free decision route.
//
// A page refresh must not turn into a paid model call every time. Successful
// bodies are cached briefly, concurrent refreshes share one build, and paid
// inference has per-client and global limits. The quote size is validated before
// this controller is called.
const assert = (condition, message) => { if (!condition) throw new Error(message); };

export function createDecisionRouteController({
  build, ttlMs = 30_000, maxInferencePerMinute = 12, maxPerClientPerMinute = 4,
  now = Date.now, maxCacheEntries = 256,
} = {}) {
  assert(typeof build === 'function', 'A decision builder is required');
  const cache = new Map();
  const inflight = new Map();
  const inference = [];
  const byClient = new Map();

  const prune = () => {
    const cutoff = now() - 60_000;
    while (inference.length && inference[0] <= cutoff) inference.shift();
    for (const [key, times] of byClient) {
      const live = times.filter((at) => at > cutoff);
      if (live.length) byClient.set(key, live);
      else byClient.delete(key);
    }
  };

  const limited = (client) => {
    prune();
    return inference.length >= maxInferencePerMinute || (byClient.get(client)?.length ?? 0) >= maxPerClientPerMinute;
  };

  const take = (client) => {
    const at = now();
    inference.push(at);
    byClient.set(client, [...(byClient.get(client) ?? []), at]);
  };

  async function get(size, { client = 'anonymous' } = {}) {
    const hit = cache.get(size);
    if (hit && now() < hit.expires) return { body: hit.body, cached: true, deduped: false };
    const pending = inflight.get(size);
    if (pending) return { body: await pending, cached: false, deduped: true };
    if (limited(client)) {
      if (hit) return { body: hit.body, cached: true, stale: true, limited: true };
      const error = new Error('The paid decision refresh is rate limited. Try again shortly.');
      error.status = 429;
      error.retryAfter = 30;
      throw error;
    }
    take(client);
    const promise = build(size).then((body) => {
      if (!cache.has(size) && cache.size >= maxCacheEntries) cache.delete(cache.keys().next().value);
      cache.set(size, { body, expires: now() + ttlMs });
      return body;
    }).finally(() => inflight.delete(size));
    inflight.set(size, promise);
    return { body: await promise, cached: false, deduped: false };
  }

  return { get, cache, inflight };
}
