import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDecisionRouteController } from '../decision-route-guard.mjs';

test('concurrent refreshes share one paid build and a fresh cache avoids another', async () => {
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let clock = 1_000;
  const route = createDecisionRouteController({
    now: () => clock,
    build: async (size) => { calls++; await gate; return { size }; },
  });
  const first = route.get('0.001', { client: 'a' });
  const second = route.get('0.001', { client: 'b' });
  release();
  const [left, right] = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.equal(left.deduped, false);
  assert.equal(right.deduped, true);
  assert.equal(left.body, right.body);
  clock += 10_000;
  const cached = await route.get('0.001', { client: 'c' });
  assert.equal(calls, 1);
  assert.equal(cached.cached, true);
});

test('paid inference is rate limited per client and globally with a stale fallback', async () => {
  let clock = 1_000;
  let calls = 0;
  const route = createDecisionRouteController({
    now: () => clock, ttlMs: 1_000, maxInferencePerMinute: 2, maxPerClientPerMinute: 1,
    build: async (size) => { calls++; return { size, call: calls }; },
  });
  await route.get('0.001', { client: 'a' });
  clock += 2_000;
  await assert.rejects(route.get('0.002', { client: 'a' }), /rate limited/);
  clock += 2_000;
  const stale = await route.get('0.001', { client: 'a' });
  assert.equal(stale.stale, true);
  assert.equal(stale.limited, true);
  assert.equal(calls, 1);
  clock += 70_000;
  const fresh = await route.get('0.002', { client: 'c' });
  assert.equal(fresh.cached, false);
  assert.equal(calls, 2);
});
