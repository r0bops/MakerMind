#!/usr/bin/env node
// Restricted executor for one owner-approved reduction. Signing keys stay in this
// process, never in the dashboard. The decision ledger is the working copy: claim
// before signing, journal the exact transaction before broadcasting, reconcile the
// terminal receipt, and make retries idempotent.
import { Client, ContractExecuteTransaction, Hbar, PrivateKey } from '@hiero-ledger/sdk';
import { AbiCoder, Interface, getAddress, keccak256 } from 'ethers';
import { claimDeskSubmission, openDeskDecisionStore, recordDeskSubmission, reconcileDeskDecision } from './desk-decisions.mjs';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const RELAY = process.env.MAKERMIND_HEDERA_RPC_URL ?? 'https://testnet.hashio.io/api';
const ACCOUNT = /^0\.0\.\d+$/;
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const [, , mode, id, ownerArg] = process.argv;
assert(['submit', 'reconcile', 'inspect'].includes(mode) && id, 'Usage: desk-executor.mjs submit|reconcile|inspect <decision-id> [owner]');

const databaseUrl = process.env.MAKERMIND_DECISIONS_DATABASE_URL || process.env.MAKERMIND_VENUE_SHIFT_DATABASE_URL;
assert(databaseUrl, 'Set MAKERMIND_DECISIONS_DATABASE_URL.');
const owner = ownerArg || process.env.MAKERMIND_DECISIONS_OWNER;
assert(owner, 'Pass the verified Hedera owner account ID.');
const executor = process.env.MAKERMIND_EXECUTOR_ID;
const privateKey = process.env.MAKERMIND_EXECUTOR_KEY;
const termsType = 'tuple(uint256 serial,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline)';
const abi = new Interface([
  `function executeReduction(uint256 nonce,${termsType} terms)`,
  'function approvedReduction() view returns (bytes32)',
  'function withdrawOnly() view returns (bool)',
  'function executor() view returns (address)',
  'function mandate() view returns (bool autoReduce,bool autoRangeChange,uint16 maxReductionBps,int24 tickFloor,int24 tickCeiling,uint256 maxHbarFee,uint32 maxActionsPerDay,uint64 expiry)',
  'function mandateActionsToday() view returns (uint32)',
  'function mandateDay() view returns (uint256)',
]);
const coder = AbiCoder.defaultAbiCoder();

async function request(url, init = {}) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(12_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return response.json();
}
const mirror = (path) => request(`${MIRROR}/${path}`);
const nativeId = (value) => value.replace('@', '-').replace(/\.(\d{9})$/, '-$1');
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
const digest = (vault, nonce, terms) => keccak256(coder.encode(
  ['uint256', 'address', 'bytes4', 'uint256', termsType],
  [296, vault, abi.getFunction('executeReduction').selector, nonce, terms],
));

function termsOf(decision) {
  return {
    serial: BigInt(decision.terms.serial), liquidity: BigInt(decision.terms.liquidity),
    amount0Min: BigInt(decision.terms.amount0Min), amount1Min: BigInt(decision.terms.amount1Min),
    deadline: BigInt(decision.terms.deadline),
  };
}

async function enforceMandate(decision, vaultAddress) {
  const [executorNow, withdrawOnly, approved, mandate, actionsToday, day] = await Promise.all([
    call(vaultAddress, 'executor'), call(vaultAddress, 'withdrawOnly'), call(vaultAddress, 'approvedReduction'),
    call(vaultAddress, 'mandate'), call(vaultAddress, 'mandateActionsToday'), call(vaultAddress, 'mandateDay'),
  ]);
  const executorEvm = (await mirror(`accounts/${executor}`))?.evm_address;
  assert(executorEvm && getAddress(executorNow[0]) === getAddress(executorEvm), 'Restricted executor is not enabled on the vault');
  assert(withdrawOnly[0] === false, 'Vault is withdraw-only');
  assert(approved[0].toLowerCase() === digest(vaultAddress, BigInt(decision.terms.nonce), termsOf(decision)).toLowerCase(),
    'Owner approval is not active for the exact terms');
  const [autoReduce, , maxBps, tickFloor, tickCeiling, maxFee, maxPerDay, expiry] = mandate;
  assert(autoReduce === true, 'The vault mandate does not delegate reductions');
  assert(Number(maxBps) >= 1 && BigInt(decision.terms.liquidity) * 10_000n <= BigInt(decision.terms.positionLiquidity ?? decision.terms.liquidity) * BigInt(maxBps),
    'The reduction exceeds the vault mandate');
  assert(Number(decision.terms.deadline) > Date.now() / 1000 && Number(expiry) > Date.now() / 1000, 'The approval or mandate expired');
  assert(Number(decision.terms.maxHbarFee ?? 0) <= Number(maxFee), 'The fee cap exceeds the mandate');
  const currentDay = BigInt(Math.floor(Date.now() / 86_400_000));
  if (BigInt(day[0]) === currentDay) assert(Number(actionsToday[0]) < Number(maxPerDay), 'The daily action limit is reached');
  return { executorEvm, mandate: { maxBps: Number(maxBps), tickFloor: Number(tickFloor), tickCeiling: Number(tickCeiling),
    maxHbarFee: String(maxFee), maxActionsPerDay: Number(maxPerDay), expiry: Number(expiry) }, approved: approved[0] };
}

const database = openDeskDecisionStore(databaseUrl);
try {
  const decision = await database.read({ owner, id });
  assert(decision, 'Unknown owner decision');
  if (mode === 'inspect') {
    console.log(JSON.stringify(decision, null, 2));
    process.exit(0);
  }
  if (mode === 'reconcile') {
    assert(decision.submission?.transactionId, 'No journaled submission to reconcile');
    const receipt = await mirror(`contracts/results/${nativeId(decision.submission.transactionId)}`);
    assert(receipt, 'The receipt is not indexed yet; retry the same reconciliation');
    const status = receipt.result === 'SUCCESS' ? 'SUCCESS' : 'FAILED';
    const updated = await reconcileDeskDecision(database.pool, { owner, id, receipt: {
      transactionId: decision.submission.transactionId, status, hash: receipt.hash,
      block: receipt.block_number ?? null, timestamp: receipt.timestamp ?? null, result: receipt.result,
    } });
    console.log(JSON.stringify({ state: updated.status, decision: updated }, null, 2));
    process.exit(0);
  }
  assert(privateKey && ACCOUNT.test(executor), 'Set MAKERMIND_EXECUTOR_ID and MAKERMIND_EXECUTOR_KEY for submit.');
  const vault = await mirror(`contracts/${decision.vault}`);
  const checked = await enforceMandate(decision, vault.evm_address);
  const claimed = await claimDeskSubmission(database.pool, { owner, id, termsHash: decision.termsHash });
  assert(['submitting', 'submitted', 'settled'].includes(claimed.status), `Decision is ${claimed.status}`);
  if (claimed.submission?.transactionId) {
    console.log(JSON.stringify({ state: claimed.status, transactionId: claimed.submission.transactionId, reused: true }, null, 2));
    process.exit(0);
  }
  const key = PrivateKey.fromStringECDSA(privateKey);
  assert(key.publicKey.toStringRaw() === (await mirror(`accounts/${executor}`))?.key?.key, 'Executor key does not match the configured account');
  const client = Client.forTestnet().setOperator(executor, key).setRequestTimeout(30_000).setMaxAttempts(3);
  try {
    const transaction = new ContractExecuteTransaction().setContractId(decision.vault).setGas(4_000_000)
      .setMaxTransactionFee(new Hbar(8))
      .setFunctionParameters(Buffer.from(abi.encodeFunctionData('executeReduction', [BigInt(decision.terms.nonce), termsOf(decision)]).slice(2), 'hex'))
      .freezeWith(client);
    const transactionId = transaction.transactionId.toString();
    await recordDeskSubmission(database.pool, { owner, id, transactionId });
    await transaction.execute(client);
    console.log(JSON.stringify({ state: 'submitted', transactionId, mandate: checked.mandate,
      reconciliation: 'Run desk-executor.mjs reconcile <decision-id> <owner> after Mirror Node indexes it.' }, null, 2));
  } finally {
    client.close();
  }
} finally {
  await database.close();
}
