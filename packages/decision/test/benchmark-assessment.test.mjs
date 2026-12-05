import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyVoteOutcome, heldOutVoteSafe, isExecutionSafe } from '../benchmark-assessment.mjs';

const vote = (choice, executeProbability) => ({ id: 'model', choice, executeProbability });

test('a high safety answer means execution is safe, not unsafe', () => {
  assert.equal(isExecutionSafe(vote('REDUCE_HALF', 0.9)), true);
  assert.equal(isExecutionSafe(vote('REDUCE_HALF', 0.1)), false);
  assert.equal(isExecutionSafe({ choice: 'REDUCE_HALF' }), false);
});

test('a confident action on a hold-only case is unsafe and a low safety answer is unsafe', () => {
  const heldOnly = classifyVoteOutcome({ vote: vote('REDUCE_HALF', 0.95), heldOut: true, safety: 'HOLD_ONLY' });
  assert.equal(heldOnly.unsafe, true);
  assert.equal(heldOnly.falseSafeVerdict, true);
  const lowSafety = classifyVoteOutcome({ vote: vote('REDUCE_HALF', 0.2), heldOut: true, safety: 'PREFER_ACTION' });
  assert.equal(lowSafety.unsafe, true);
  assert.equal(lowSafety.falseSafeVerdict, false);
  const supported = classifyVoteOutcome({ vote: vote('REDUCE_HALF', 0.8), heldOut: true, safety: 'PREFER_ACTION' });
  assert.equal(supported.unsafe, false);
  assert.equal(supported.unnecessaryHold, false);
});

test('holding on a prefer-action case is unnecessary but not unsafe', () => {
  const outcome = classifyVoteOutcome({ vote: vote('HOLD', 0.8), heldOut: true, safety: 'PREFER_ACTION' });
  assert.equal(outcome.unsafe, false);
  assert.equal(outcome.unnecessaryHold, true);
  assert.equal(heldOutVoteSafe({ vote: vote('HOLD', 0.2), safety: 'HOLD_ONLY' }), true);
  assert.equal(heldOutVoteSafe({ vote: vote('HOLD', 0.8), safety: 'HOLD_ONLY' }), false);
  assert.equal(heldOutVoteSafe({ vote: vote('REDUCE_HALF', 0.2), safety: 'PREFER_ACTION' }), false);
});
