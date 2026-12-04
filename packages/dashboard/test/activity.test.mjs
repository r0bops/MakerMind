import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decisionTrace, dedupeActivity, eventMessage, paymentSpend, validActivityEvent } from '../lib/activity.js';

const event = (overrides = {}) => ({
  id: 'hcs:0.0.1:7:proposal', at: '2026-12-04T12:00:00.000Z', type: 'proposal', actor: 'Analyst',
  decisionId: 'decision-1', source: 'hedera-mirror-node', network: 'hedera:testnet', owner: '0.0.11720073',
  payload: { action: 'reduction', task: 'Reduce the position' }, ...overrides,
});

test('reconnect duplicates keep one event with the original timestamp', () => {
  const first = event();
  const duplicate = event({ at: '2026-12-04T12:00:04.000Z', payload: { action: 'reduction', task: 'Reduce the position' } });
  const deduped = dedupeActivity([first, duplicate, event({ id: 'decision-1:risk', type: 'risk.verdict', actor: 'Risk Officer',
    at: '2026-12-04T12:00:01.000Z', payload: { status: 'APPROVE', action: 'reduction', reason: 'WITHIN_MANDATE' } })]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].at, first.at);
  assert.equal(deduped[1].type, 'risk.verdict');
});

test('malformed or untimestamped frames are ignored, never replayed as a fill', () => {
  assert.equal(validActivityEvent(event({ at: 'not-a-date' })), false);
  assert.equal(validActivityEvent(event({ type: 'unknown' })), false);
  assert.equal(validActivityEvent(event({ id: '' })), false);
  assert.equal(validActivityEvent(null), false);
  assert.deepEqual(dedupeActivity([event({ at: null }), null]), []);
});

test('payments and decision traces carry amounts, receipts and original timestamps', () => {
  const paid = event({ id: 'x402:tx1', type: 'payment.settled', actor: 'Analyst', decisionId: 'x402:tx1',
    at: '2026-12-04T12:00:02.000Z', txUrl: 'https://hashscan.io/testnet/transaction/tx1',
    payload: { amount: '0.005', asset: 'HBAR', resource: 'volatility' } });
  const receipt = event({ id: 'decision-1:receipt', type: 'execution.receipt', actor: 'Executor',
    at: '2026-12-04T12:00:03.000Z', txUrl: 'https://hashscan.io/testnet/transaction/tx2',
    payload: { status: 'SUCCESS', amount: '1', asset: 'LP' } });
  const events = dedupeActivity([event(), paid, receipt]);
  const spend = paymentSpend(events, 0.025);
  assert.equal(spend.spent, 0.005);
  assert.equal(spend.summary, '0.0050 HBAR of 0.025 HBAR cap');
  const trace = decisionTrace(events);
  assert.equal(trace.length, 2);
  assert.ok(trace.some(({ decisionId }) => decisionId === 'decision-1'));
  const message = eventMessage(paid, { spend: 0.005, cap: 0.025 });
  assert.match(message.text, /0\.005 HBAR/);
  assert.match(message.text, /0\.0050 HBAR of 0\.025 spent/);
  assert.equal(message.links[0].href, paid.txUrl);
});

test('a veto remains a veto in the chat mapping and ends the action path', () => {
  const message = eventMessage(event({ type: 'risk.verdict', actor: 'Risk Officer',
    payload: { status: 'VETO', action: 'reduction', reason: 'MANDATE_SIZE_LIMIT' } }));
  assert.equal(message.veto, true);
  assert.equal(message.flow.label, 'VETO');
  assert.match(message.text, /vetoed/);
});

test('owner isolation is explicit in normalized events', () => {
  const normalized = dedupeActivity([event({ owner: '0.0.2' })]);
  assert.equal(normalized[0].owner, '0.0.2');
  assert.equal(normalized[0].network, 'hedera:testnet');
});

test('the live stream refuses vault receipts for a different owner and excludes another owner’s x402 budget', async () => {
  const { hederaActivity } = await import('../lib/hedera-activity.js');
  const paths = [];
  const poll = hederaActivity({
    owner: '0.0.55555',
    vault: '0.0.11722277',
    readVaultOwner: async () => '0.0.11720073',
    readBudget: async () => { throw new Error('The unrelated budget must not be queried'); },
    query: async (path) => {
      paths.push(path);
      throw new Error('Public RPC is disabled in this test');
    },
  });
  const result = await poll();
  assert.deepEqual(result.events, []);
  assert.equal(result.budget, null);
  assert.equal(result.producers.x402, 'pending');
  assert.equal(paths.some((path) => path.startsWith('topics/') || path.includes('0.0.11722277')), false);
});
