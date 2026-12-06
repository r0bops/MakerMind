import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AbiCoder, Interface, keccak256 } from 'ethers';
import { classifySubmission, executionCalldata, reconcileDeskSubmission, REDUCTION_ABI, verifyReductionReceipt } from '../desk-recovery.mjs';

const vault = '0.0.11721194';
const vaultAddress = '0x0000000000000000000000000000000000b2d9ea';
const executor = { id: '0.0.11719995', address: '0x101fd4c684bc79cd8d132643db00ccb9aadd1ef2' };
const now = 1_800_000_000;
const terms = { serial: '530', liquidity: '1000000', amount0Min: '1', amount1Min: '1', deadline: now + 600, nonce: '8' };
const decision = {
  id: `desk:${'a'.repeat(64)}`, owner: '0.0.11720073', vault, status: 'submitted', terms,
  submission: { transactionId: `0.0.11719995@${now - 60}.000000000`, recordedAt: new Date((now - 60) * 1000).toISOString(),
    signedBytes: 'base64' },
};
const hash = `0x${'1'.repeat(64)}`;

function receipt({ result = 'SUCCESS', from = executor.address, data = executionCalldata(decision), liquidity = 1000000n } = {}) {
  const { data: eventData, topics } = REDUCTION_ABI.encodeEventLog('PositionReduced', [
    530n, 8n, liquidity, [123n, 10n, 11n, 2n, 3n],
  ]);
  return {
    hash, result, contract_id: vault, to: vaultAddress, from,
    block_number: '1200', timestamp: `${now}.000000000`, function_parameters: data,
    logs: [{ index: 2, address: vaultAddress, topics, data: eventData }],
  };
}

function database(overrides = {}) {
  let current = { ...decision };
  return {
    get current() { return current; },
    read: async () => current,
    reconcile: async ({ receipt: settled }) => { current = { ...current, status: settled.status === 'SUCCESS' ? 'settled' : 'failed', receipt: settled }; return current; },
    recordReconciliation: async ({ reconciliation }) => { current = { ...current, reconciliation }; return current; },
    recoverClaim: async () => { current = { ...current, status: 'approved', submission: null, reconciliation: { state: 'recovered-before-journal' } }; return current; },
    ...overrides,
  };
}

test('pending consensus, indexing delay and expired submission stay distinct', () => {
  assert.equal(classifySubmission({ decision, now: now - 30 }).state, 'pending-consensus');
  assert.equal(classifySubmission({ decision, now: now + 90 }).state, 'indexing-delay');
  assert.equal(classifySubmission({ decision, now: now + 500 }).state, 'expired-submission');
  assert.equal(classifySubmission({ decision, now, receipt: receipt() }).state, 'confirmed-success');
  assert.equal(classifySubmission({ decision, now, receipt: receipt({ result: 'CONTRACT_REVERT_EXECUTED' }) }).state, 'confirmed-failure');
  assert.equal(classifySubmission({ decision, now, lookupError: 'relay timeout' }).state, 'unresolved-lookup');
  assert.equal(classifySubmission({ decision, now: now + 500 }).safeToReplace, false);
});

test('a successful receipt is checked for vault, caller, exact calldata and PositionReduced', () => {
  const verified = verifyReductionReceipt({ receipt: receipt(), decision, vaultAddress, executor });
  assert.equal(verified.status, 'SUCCESS');
  assert.equal(verified.settlement.serial, '530');
  assert.equal(verified.settlement.remainingLiquidity, '123');
  assert.deepEqual(verified.settlement.collected, ['2', '3']);
  assert.throws(() => verifyReductionReceipt({ receipt: receipt({ from: '0x' + '2'.repeat(40) }), decision, vaultAddress, executor }), /caller/);
  assert.throws(() => verifyReductionReceipt({ receipt: receipt({ data: '0xdeadbeef' }), decision, vaultAddress, executor }), /calldata/);
  assert.throws(() => verifyReductionReceipt({ receipt: receipt({ liquidity: 999n }), decision, vaultAddress, executor }), /event differs/);
  assert.throws(() => verifyReductionReceipt({ receipt: receipt({ result: 'FAILED' }), decision, vaultAddress, executor }), /successful/);
});

test('an ambiguous relay response is unresolved and never replaced', async () => {
  const db = database();
  const pending = await reconcileDeskSubmission({ database: db, owner: decision.owner, id: decision.id,
    readReceipt: async () => null, now: now + 90, vaultAddress, executor });
  assert.equal(pending.state, 'indexing-delay');
  assert.equal(pending.reconciliation.safeToReplace, false);

  const timeout = await reconcileDeskSubmission({ database: db, owner: decision.owner, id: decision.id,
    readReceipt: async () => { throw new Error('relay timeout'); }, now: now + 90, vaultAddress, executor });
  assert.equal(timeout.state, 'unresolved-lookup');
  assert.equal(timeout.reconciliation.safeToReplace, false);
});

test('a late success settles once and a duplicate response is idempotent', async () => {
  const db = database();
  const settled = await reconcileDeskSubmission({ database: db, owner: decision.owner, id: decision.id,
    readReceipt: async () => receipt(), now: now + 10, vaultAddress, executor });
  assert.equal(settled.state, 'confirmed-success');
  assert.equal(settled.decision.status, 'settled');
  assert.equal(settled.receipt.settlement.remainingLiquidity, '123');
  const duplicate = await reconcileDeskSubmission({ database: db, owner: decision.owner, id: decision.id,
    readReceipt: async () => receipt(), now: now + 20, vaultAddress, executor });
  assert.equal(duplicate.state, 'confirmed-success');
  assert.equal(duplicate.decision.receipt.hash, hash);
});

test('a crash after claiming but before journaling is recoverable without a chain action', async () => {
  const claimed = { ...decision, status: 'submitting', submission: null,
    claimedAt: new Date((now - 300) * 1000).toISOString(), updatedAt: new Date((now - 300) * 1000).toISOString() };
  const db = database({ read: async () => claimed, recoverClaim: async () => ({ ...claimed, status: 'approved', submission: null }) });
  const recovered = await reconcileDeskSubmission({ database: db, owner: decision.owner, id: decision.id,
    readReceipt: async () => { throw new Error('must not read'); }, now, vaultAddress, executor });
  assert.equal(recovered.state, 'recovered-before-journal');
  assert.equal(recovered.decision.status, 'approved');
  assert.equal(recovered.decision.submission, null);
});

test('a terminal revert settles as failed only after the exact receipt is verified', async () => {
  const db = database();
  const failed = await reconcileDeskSubmission({ database: db, owner: decision.owner, id: decision.id,
    readReceipt: async () => receipt({ result: 'CONTRACT_REVERT_EXECUTED' }), now: now + 10, vaultAddress, executor });
  assert.equal(failed.state, 'confirmed-failure');
  assert.equal(failed.decision.status, 'failed');
});

test('a mandate receipt binds to the standing selector and nonce zero', () => {
  const delegated = { ...decision, proposal: { authorization: 'standing-reduction' }, terms: { ...terms, nonce: '0' } };
  const sent = executionCalldata(delegated);
  const logged = receipt({ data: sent });
  const event = REDUCTION_ABI.encodeEventLog('PositionReduced', [530n, 0n, 1000000n, [123n, 10n, 11n, 2n, 3n]]);
  logged.logs[0] = { ...logged.logs[0], ...event };
  const verify = r => verifyReductionReceipt({ receipt: r, decision: delegated, vaultAddress, executor });
  assert.equal(verify(logged).settlement.nonce, '0');
  assert.throws(() => verify({ ...logged, function_parameters: executionCalldata(decision) }), /calldata/);
  assert.throws(() => verify(receipt({ data: sent })), /event differs/);
});
