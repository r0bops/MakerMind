import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionReference, checkCoordinatedAction } from '../coordination.mjs';

const plan = { network: 'hedera:testnet', vault: '0.0.42', nonce: '4',
  terms: { serial: '488', liquidity: '101512499', amount0Min: '2984999', amount1Min: '2984999', deadline: 1000 } };
const proposal = { action: actionReference(plan), sequence: 2, expiresAt: 1000 };
const approval = { action: proposal.action, proposalSequence: 2, expiresAt: 1000, status: 'APPROVE' };

test('the executor accepts only an active approval for the exact proposal', () => {
  assert.equal(checkCoordinatedAction(plan, proposal, approval, 999), approval);
  assert.throws(() => checkCoordinatedAction(plan, proposal, undefined, 999), /No matching/);
  assert.throws(() => checkCoordinatedAction(plan, proposal, { ...approval, proposalSequence: 1 }, 999), /No matching/);
  assert.throws(() => checkCoordinatedAction(plan, proposal, approval, 1001), /expired/);
  const changed = { ...plan, terms: { ...plan.terms, liquidity: '101512500' } };
  assert.throws(() => checkCoordinatedAction(changed, proposal, approval, 999), /No matching/);
});

test('a matching veto blocks execution', () => {
  const veto = { ...approval, status: 'VETO', reason: 'MANDATE_SIZE_LIMIT' };
  assert.throws(() => checkCoordinatedAction(plan, proposal, veto, 999), /HCS-10 veto: MANDATE_SIZE_LIMIT/);
});
