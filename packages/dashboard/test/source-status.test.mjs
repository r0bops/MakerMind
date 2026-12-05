import assert from 'node:assert/strict';
import test from 'node:test';

import { aggregateSourceStatus, chainObservedAt } from '../lib/source-status.js';

const complete = {
  chain: { status: 'live' },
  exposure: { status: 'live' },
  shifts: { status: 'empty' },
  scoring: { status: 'verified' },
  vault: { status: 'live' },
};

test('a complete snapshot is live, including an empty journal', () => {
  assert.equal(aggregateSourceStatus(complete, [{ status: 'live' }, { status: 'empty' }]), 'live');
});

test('a cached, missing, stale, or mismatched required read is partial', () => {
  assert.equal(aggregateSourceStatus({ ...complete, chain: { status: 'cached' } }), 'partial');
  assert.equal(aggregateSourceStatus({ ...complete, scoring: { status: 'mismatch' } }), 'partial');
  assert.equal(aggregateSourceStatus({ ...complete, exposure: { status: 'unavailable' } }), 'partial');
  assert.equal(aggregateSourceStatus(complete, [{ status: 'cached' }]), 'partial');
  assert.equal(aggregateSourceStatus(complete, [{ status: 'unavailable' }]), 'partial');
  assert.equal(aggregateSourceStatus(complete, [null]), 'partial');
  assert.equal(aggregateSourceStatus({ ...complete, vault: undefined }), 'partial');
});

test('only a snapshot whose every required read failed is unavailable', () => {
  assert.equal(aggregateSourceStatus({
    chain: { status: 'unavailable' },
    exposure: { status: 'unavailable' },
    shifts: { status: 'unavailable' },
    scoring: { status: 'unavailable' },
    vault: { status: 'unavailable' },
  }, [{ status: 'unavailable' }, { status: 'unavailable' }]), 'unavailable');
  assert.equal(aggregateSourceStatus(), 'unavailable');
});

test('a cached chain keeps the original observation time', () => {
  const observedAt = '2026-12-05T02:25:00.000Z';
  const cached = { at: Date.parse('2026-12-05T02:30:00.000Z'), servedAt: '2026-12-05T02:31:00.000Z',
    source: { status: 'cached', observedAt } };
  assert.equal(chainObservedAt(cached), observedAt);
});

test('legacy cached payloads fall back to the chain read time, never the serve time', () => {
  const at = Date.parse('2026-12-05T02:30:00.000Z');
  assert.equal(chainObservedAt({ at, servedAt: '2026-12-05T02:31:00.000Z' }), new Date(at).toISOString());
  assert.equal(chainObservedAt({ servedAt: '2026-12-05T02:31:00.000Z' }), null);
  assert.equal(chainObservedAt(null), null);
});
