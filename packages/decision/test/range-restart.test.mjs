import assert from 'node:assert/strict';
import test from 'node:test';
import { rangePlanStillUsable } from '../testnet-range-proof.mjs';

const plan = { nonce: '7', terms: [['497', '160015310', '0', '0', '150'], [-420, 420, '1', '1', '0', '0', '1', '140']] };
const liveApproval = '0x' + 'a'.repeat(64);
const clearedApproval = '0x' + '0'.repeat(64);

test('a resumed range change requires live terms and the on-chain approval nonce', () => {
  const beforeApproval = { timestamp: 139n, nonce: 6n, approval: clearedApproval, approvalSubmitted: false };
  assert.equal(rangePlanStillUsable(plan, beforeApproval), true);
  assert.equal(rangePlanStillUsable(plan, { ...beforeApproval, timestamp: 140n }), false);
  assert.equal(rangePlanStillUsable(plan, { ...beforeApproval, nonce: 7n }), false);

  const afterApproval = { timestamp: 139n, nonce: 7n, approval: liveApproval, approvalSubmitted: true };
  assert.equal(rangePlanStillUsable(plan, afterApproval), true);
  assert.equal(rangePlanStillUsable(plan, { ...afterApproval, approval: clearedApproval }), false);
  assert.equal(rangePlanStillUsable(plan, { ...afterApproval, nonce: 8n }), false);
});
