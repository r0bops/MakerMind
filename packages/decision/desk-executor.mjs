#!/usr/bin/env node
// Restricted executor for one owner-approved reduction. Signing keys stay in this
// process, never in the dashboard. The decision ledger is the working copy: claim
// before signing, journal the exact transaction before broadcasting, reconcile the
// terminal receipt, and make retries idempotent.
import { withWorkerActivity } from './worker-activity.mjs';
import { readFileSync } from 'node:fs';
import { Client, ContractExecuteTransaction, Hbar, PrivateKey, Transaction } from '@hiero-ledger/sdk';
import { Interface, getAddress } from 'ethers';
import { STANDING_REDUCTION, checkStandingReduction } from './desk-mandate.mjs';
import { approvalCalldata, assertActiveReductionApproval } from './desk-approval.mjs';
import { claimDeskSubmission, openDeskDecisionStore, readSignedDeskSubmission,
  recordDeskSubmission, recordDeskRisk } from './desk-decisions.mjs';
import { assertDecisionCurrent, assertExecutableDeskReference, inspectDecisionFreshness } from './desk-freshness.mjs';
import { prepareDeskDecision } from './desk-preparation.mjs';
import { REDUCTION_ABI, executionCalldata, nativeTransactionId, reconcileDeskSubmission } from './desk-recovery.mjs';
import { assertLiveRisk, hasPositiveReductionScore, verifyDeskRisk } from './desk-risk.mjs';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const RELAY = process.env.MAKERMIND_HEDERA_RPC_URL ?? 'https://testnet.hashio.io/api';
const ACCOUNT = /^0\.0\.\d+$/;
const HASH = /^0x[\da-f]{64}$/i;
const assert = (condition, message) => { if (!condition) throw new Error(message); };

const [, , mode, id, ownerArg] = process.argv;
assert(['create', 'submit', 'reconcile', 'inspect'].includes(mode) && id,
  'Usage: desk-executor.mjs create <operator-plan.json> | submit|reconcile|inspect <decision-id> [owner]');

const databaseUrl = process.env.MAKERMIND_DECISIONS_DATABASE_URL || process.env.MAKERMIND_VENUE_SHIFT_DATABASE_URL;
assert(databaseUrl, 'Set MAKERMIND_DECISIONS_DATABASE_URL.');
const owner = ownerArg || process.env.MAKERMIND_DECISIONS_OWNER;
assert(mode === 'create' || ACCOUNT.test(owner ?? ''), 'Pass the Hedera owner account ID.');
const executor = process.env.MAKERMIND_EXECUTOR_ID;
const privateKey = process.env.MAKERMIND_EXECUTOR_KEY;
const abi = new Interface([
  'function approvedReduction() view returns (bytes32)',
  'function withdrawOnly() view returns (bool)',
  'function executor() view returns (address)',
  'function mandate() view returns (bool autoReduce,bool autoRangeChange,uint16 maxReductionBps,int24 tickFloor,int24 tickCeiling,uint256 maxHbarFee,uint32 maxActionsPerDay,uint64 expiry)',
  'function owner() view returns (address)',
  'function reductionNonce() view returns (uint256)',
  'function positionNft() view returns (address)',
  'function positionManager() view returns (address)',
  'function ownerOf(uint256 serial) view returns (address)',
  'function positions(uint256 serial) view returns (address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)',
]);

async function request(url, init = {}) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(12_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return response.json();
}
const mirror = (path) => request(`${MIRROR}/${path}`);
async function rpc(method, params) {
  const body = await request(RELAY, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  if (body?.error) throw new Error(body.error.message);
  return body.result;
}
async function call(to, name, args = []) {
  const result = await rpc('eth_call', [{ to, data: abi.encodeFunctionData(name, args) }, 'latest']);
  return abi.decodeFunctionResult(name, result);
}

const longZero = (account) => getAddress('0x' + BigInt(account.split('.')[2]).toString(16).padStart(40, '0'));
const sameAccount = (address, account, alias) =>
  getAddress(address) === longZero(account) || (alias && getAddress(address) === getAddress(alias));

async function reductionContext(decision) {
  assert(ACCOUNT.test(decision.owner) && ACCOUNT.test(decision.vault), 'Expected Hedera owner and vault IDs');
  assert(await rpc('eth_chainId', []) === '0x128', 'Hedera testnet is required');
  const [vault, account] = await Promise.all([mirror(`contracts/${decision.vault}`), mirror(`accounts/${decision.owner}`)]);
  assert(vault?.contract_id === decision.vault && !vault.deleted && account?.account === decision.owner && !account.deleted,
    'Owner or vault is unavailable');
  const address = getAddress(vault.evm_address);
  const [mandateResult, ...reads] = await Promise.all([
    call(address, 'mandate').then((value) => ({ value })).catch((error) => {
      if (!/execution reverted|contract_revert|revert/i.test(error.message)) throw error;
      return { error: error.message };
    }),
    call(address, 'owner'), call(address, 'executor'), call(address, 'withdrawOnly'), call(address, 'approvedReduction'),
    call(address, 'reductionNonce'), call(address, 'positionNft'), call(address, 'positionManager'),
  ]);
  const [[chainOwner], [executorNow], [withdrawOnly], [approved], [nonce], [nft], [manager]] = reads;
  assert(sameAccount(chainOwner, decision.owner, account.evm_address), 'The named owner does not control this vault');
  assert(!withdrawOnly, 'Vault is withdraw-only');
  const serial = BigInt(decision.terms.serial);
  const [[holder], position] = await Promise.all([call(nft, 'ownerOf', [serial]), call(manager, 'positions', [serial])]);
  assert(getAddress(holder) === address, 'The selected position is outside vault custody');
  const now = Date.now() / 1000;
  const positionLiquidity = position[5];
  assert(Number(decision.terms.deadline) > now, 'The action deadline has expired');
  if (mandateResult.value) {
    const [autoReduce, autoRangeChange, maxBps, , , , maxActionsPerDay, expiry] = mandateResult.value;
    assert(autoReduce && maxBps > 0n && Number(expiry) > now, 'The desk requires an active reduction mandate');
    assert(BigInt(decision.terms.liquidity) * 10_000n <= positionLiquidity * maxBps, 'The reduction exceeds the live size limit');
    return { address, chainOwner, executorNow, approved, nonce, positionLiquidity, maxBps, expiry,
      mandate: { autoReduce: Boolean(autoReduce), autoRangeChange: Boolean(autoRangeChange), maxActionsPerDay: Number(maxActionsPerDay), maxReductionBps: Number(maxBps), expiry: Number(expiry) },
      authorization: 'standing-mandate-and-owner-approval' };
  }
  // This deployed vault predates the standing-mandate getter. The owner's
  // numbered approveReduction remains the authority; the executor verifies the
  // exact nonce and digest on chain before it can submit.
  assert(decision.approval?.transactionId || decision.proposal?.source !== 'verified-testnet-operator',
    'No standing mandate is available; the owner must approve the exact reduction');
  return { address, chainOwner, executorNow, approved, nonce, positionLiquidity,
    maxBps: 10_000n, expiry: Number(decision.terms.deadline), mandate: null,
    authorization: 'owner-explicit-approval', mandateError: mandateResult.error ?? null };
}

async function enforceApproval(decision) {
  const checked = await reductionContext(decision);
  const executorAccount = await mirror(`accounts/${executor}`);
  assert(executorAccount?.account === executor && !executorAccount.deleted &&
    sameAccount(checked.executorNow, executor, executorAccount.evm_address), 'Restricted executor is not enabled on the vault');
  assert(Number(decision.terms.deadline) <= Number(checked.expiry), 'The action deadline is outside the current mandate');
  if (decision.proposal?.authorization === STANDING_REDUCTION) {
    await simulateMandate(decision, checked);
  } else {
    assertActiveReductionApproval(decision, checked);
  }
  return executorAccount;
}

async function simulateMandate(decision, checked) {
  checkStandingReduction({ scope: process.env.MAKERMIND_AUTONOMOUS_POSITION, vault: decision.vault,
    terms: decision.terms, mandate: checked.mandate });
  const output = await rpc('eth_call', [{ from: checked.executorNow, to: checked.address, data: executionCalldata(decision) }, 'latest']);
  const [result] = REDUCTION_ABI.decodeFunctionResult('executeMandateReduction', output);
  assert(result.remainingLiquidity === checked.positionLiquidity - BigInt(decision.terms.liquidity) &&
    result.amount0Collected >= BigInt(decision.terms.amount0Min) && result.amount1Collected >= BigInt(decision.terms.amount1Min),
    'Simulated reduction differs from the reviewed terms');
}

async function enforceRisk(decision) {
  assert(decision.snapshotDigest && decision.snapshot, 'Live execution requires the block-pinned decision snapshot');
  assert(decision.candidate?.id && decision.candidate?.calldata, 'Live execution requires a scored candidate and calldata');
  assert(decision.coordination?.topic, 'Live execution requires the HCS-10 coordination record');
  const live = await verifyDeskRisk(decision);
  assert(hasPositiveReductionScore(decision), 'The funded reduction no longer has a reproducible positive score after costs');
  assertDecisionCurrent(decision);
  return assertLiveRisk({ decision, live });
}

function verifyExecutionBinding(decision) {
  assertExecutableDeskReference(decision.snapshot);
  const expected = executionCalldata(decision);
  assert(decision.candidate?.calldata?.toLowerCase() === expected.toLowerCase(),
    'The candidate calldata differs from the exact approved reduction');
  assert(decision.proposal?.source === 'verified-testnet-operator', 'Create a fresh proposal from the trusted operator');
  assert(decision.proposal?.snapshotDigest === decision.snapshotDigest, 'The proposal is bound to a different snapshot');
}

async function buildDraft(plan) {
  const { terms, owner: planOwner, vault, asset, scoreInput, market, snapshot, candidate, coordination } = plan;
  assert(ACCOUNT.test(planOwner) && ACCOUNT.test(vault), 'The operator plan needs owner and vault IDs');
  assert(market?.id && snapshot && candidate?.id && coordination?.topic,
    'The live operator plan needs a verified market, snapshot, candidate and HCS-10 connection');
  assertExecutableDeskReference(snapshot);
  assert(snapshot.reference.kind === market.reference?.kind, 'The reference kind differs from the verified market policy');
  const checked = await reductionContext({ owner: planOwner, vault, terms });
  const delegated = plan.authorization === STANDING_REDUCTION;
  if (!delegated) assert(String(terms.nonce) === String(checked.nonce + 1n), 'The prepared nonce no longer matches the next vault approval');
  const { decision: draft } = prepareDeskDecision({
    owner: planOwner, vault, network: 'hedera:testnet', asset, action: 'reduction', authorization: plan.authorization, terms,
    mandate: { expiry: Number(checked.expiry) }, market, snapshot, candidate,
    candidates: plan.candidates, coordination, requestedExpiry: plan.expiresAt,
  });
  assert(hasPositiveReductionScore(draft), 'An operator proposal requires a reproducible positive funded score after costs');
  if (delegated) await simulateMandate(draft, checked);
  else await rpc('eth_call', [{ from: checked.chainOwner, to: checked.address, data: approvalCalldata(draft) }, 'latest']);
  const risk = await verifyDeskRisk(draft);
  return { draft, risk, input: { owner: planOwner, vault, asset, action: 'reduction', terms: draft.terms, scoreInput,
    expiresAt: draft.expiresAt, market, snapshot: draft.snapshot, candidate: draft.candidate, coordination,
    mandate: { active: true, owner: planOwner, vault, network: 'hedera:testnet', autoReduce: true,
      maxReductionBps: Number(checked.maxBps), positionLiquidity: String(checked.positionLiquidity),
      expiry: Number(checked.expiry), authorization: delegated ? STANDING_REDUCTION : checked.authorization,
      standingMandate: checked.mandate } } };
}

async function run(database) {
  if (mode === 'create') {
    const plan = JSON.parse(readFileSync(id, 'utf8'));
    const { draft, risk, input } = await buildDraft(plan);
    const created = await database.create({ ...input, risk }, { verifiedOperator: true });
    if (created.risk) return created;
    const withRisk = await recordDeskRisk(database.pool, { owner: draft.owner, id: created.id, coordination: draft.coordination, risk });
    return withRisk;
  }

  const decision = await database.read({ owner, id });
  assert(decision, 'Unknown owner decision');
  if (mode === 'inspect') return decision;
  if (decision.receipt) return decision;

  assert(ACCOUNT.test(executor ?? ''), 'Set MAKERMIND_EXECUTOR_ID to verify the receipt caller');
  const executorAccount = await mirror(`accounts/${executor}`);
  const vaultRecord = await mirror(`contracts/${decision.vault}`);
  if (decision.submission || mode === 'reconcile') {
    const reconciled = await reconcileDeskSubmission({ database, owner, id,
      readReceipt: (transactionId) => mirror(`contracts/results/${nativeTransactionId(transactionId)}`),
      now: Math.floor(Date.now() / 1000), vaultAddress: vaultRecord?.evm_address,
      executor: { id: executor, address: executorAccount?.evm_address } });
    if (reconciled.resolved || mode === 'reconcile') return reconciled;
    const freshness = inspectDecisionFreshness(decision);
    if (!freshness.current) {
      assert(decision.submission?.transactionId, 'An expired decision has no journaled transaction to reconcile');
      const expired = await database.recordReconciliation({ owner, id, reconciliation: {
        state: 'expired-authorization', transactionId: decision.submission.transactionId,
        checkedAt: new Date().toISOString(), reason: freshness.reason, detail: freshness.detail,
        safeToReplace: false,
        note: 'The authorization expired after the transaction was journaled. Reconcile the original transaction ID; do not replace or re-sign it.' } });
      return { state: 'expired-authorization', transactionId: decision.submission.transactionId,
        reason: freshness.reason, decision: expired };
    }
    // A transaction that has not reached consensus yet may be rebroadcast with
    // the same frozen bytes and transaction ID. Indexing delay, lookup failure
    // and an expired submission are not safe retry cases.
    if (reconciled.state !== 'pending-consensus') {
      throw new Error(`The journaled submission is ${reconciled.state}. Reconcile transaction ${decision.submission.transactionId} before any new authorization.`);
    }
  }

  assert(privateKey && ACCOUNT.test(executor), 'Set MAKERMIND_EXECUTOR_ID and MAKERMIND_EXECUTOR_KEY for submit');
  assert(executorAccount?.account === executor && !executorAccount.deleted, 'The configured executor account is unavailable');
  assert(vaultRecord?.contract_id === decision.vault && !vaultRecord.deleted, 'The selected vault is unavailable');
  verifyExecutionBinding(decision);
  assertDecisionCurrent(decision);
  await enforceApproval(decision);
  await enforceRisk(decision);
  const key = PrivateKey.fromStringECDSA(privateKey);
  assert(key.publicKey.toStringRaw() === executorAccount.key?.key, 'Executor key does not match the configured account');

  const client = Client.forTestnet().setOperator(executor, key).setRequestTimeout(30_000).setMaxAttempts(3);
  try {
    const reference = { owner, id, termsHash: decision.termsHash };
    let saved = await readSignedDeskSubmission(database.pool, reference);
    if (!saved) {
      await claimDeskSubmission(database.pool, reference);
      const existing = await readSignedDeskSubmission(database.pool, reference);
      if (!existing) {
        // Recheck immediately before signing the frozen bytes. The decision,
        // snapshot, quote and action deadline must all still be current.
        assertDecisionCurrent(decision);
        await enforceApproval(decision);
        await enforceRisk(decision);
        const tx = new ContractExecuteTransaction().setContractId(decision.vault).setGas(4_000_000)
          .setMaxTransactionFee(new Hbar(8)).setRegenerateTransactionId(false)
          .setFunctionParameters(Buffer.from(executionCalldata(decision).slice(2), 'hex'))
          .freezeWith(client);
        await tx.sign(key);
        const signedBytes = Buffer.from(tx.toBytes()).toString('base64');
        try {
          await recordDeskSubmission(database.pool, { ...reference, transactionId: tx.transactionId.toString(), signedBytes });
        } catch (error) {
          if (!await readSignedDeskSubmission(database.pool, reference)) throw error;
        }
      }
      saved = await readSignedDeskSubmission(database.pool, reference);
    }
    assert(saved?.signedBytes, 'Legacy transaction has no saved bytes. Reconcile its original transaction ID before replacing it');
    const transaction = Transaction.fromBytes(Buffer.from(saved.signedBytes, 'base64'));
    assert(transaction.transactionId.toString() === saved.transactionId, 'Saved transaction ID differs from the journal');
    // Recheck the owner approval, custody and the Risk Officer record immediately
    // before first broadcast. The frozen transaction ID cannot change. If the
    // authorization expired after journaling, keep the original ID and use the
    // reconciliation path instead of signing or replacing the action.
    const freshness = inspectDecisionFreshness(decision);
    if (!freshness.current) {
      const expired = await database.recordReconciliation({ owner, id, reconciliation: {
        state: 'expired-authorization', transactionId: saved.transactionId,
        checkedAt: new Date().toISOString(), reason: freshness.reason, detail: freshness.detail,
        safeToReplace: false,
        note: 'The authorization expired before broadcast. Reconcile the original transaction ID; do not replace or re-sign it.' } });
      return { state: 'expired-authorization', transactionId: saved.transactionId,
        reason: freshness.reason, decision: expired };
    }
    await enforceApproval(decision);
    await enforceRisk(decision);
    const relay = Client.forTestnet().setRequestTimeout(30_000).setMaxAttempts(3);
    try {
      const response = await transaction.execute(relay);
      assert(response.transactionId.toString() === saved.transactionId, 'Unexpected submitted transaction ID');
      return { state: 'submitted', transactionId: saved.transactionId };
    } catch (error) {
      // A duplicate response, timeout or relay error after journaling is ambiguous.
      // The original transaction ID is the only safe key; never replace it here.
      await database.recordReconciliation({ owner, id, reconciliation: {
        state: 'submitted-unresolved', transactionId: saved.transactionId,
        checkedAt: new Date().toISOString(), error: error.message, safeToReplace: false,
        note: 'Reconcile this transaction ID before any new submission.' } });
      return { state: 'submitted-unresolved', transactionId: saved.transactionId, error: error.message };
    } finally {
      relay.close();
    }
  } finally {
    client.close();
  }
}

const database = openDeskDecisionStore(databaseUrl);
try {
  const result = mode === 'submit'
    ? await withWorkerActivity({ actor: 'Executor', owner, decisionId: id, task: 'processing the exact owner-approved reduction',
      summarize: result => `Submission state · ${result.state}` }, () => run(database))
    : await run(database);
  console.log(JSON.stringify(result, null, 2));
} finally {
  await database.close();
}
