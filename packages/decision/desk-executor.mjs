#!/usr/bin/env node
// Restricted executor for one owner-approved reduction. Signing keys stay in this
// process, never in the dashboard. The decision ledger is the working copy: claim
// before signing, journal the exact transaction before broadcasting, reconcile the
// terminal receipt, and make retries idempotent.
import { readFileSync } from 'node:fs';
import { Client, ContractExecuteTransaction, Hbar, PrivateKey, Transaction } from '@hiero-ledger/sdk';
import { AbiCoder, Interface, getAddress, keccak256 } from 'ethers';
import { claimDeskSubmission, openDeskDecisionStore, recordDeskSubmission, reconcileDeskDecision, readSignedDeskSubmission } from './desk-decisions.mjs';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const RELAY = process.env.MAKERMIND_HEDERA_RPC_URL ?? 'https://testnet.hashio.io/api';
const ACCOUNT = /^0\.0\.\d+$/;
const assert = (condition, message) => { if (!condition) throw new Error(message); };
import { approvalCalldata } from './desk-approval.mjs';

const [, , mode, id, ownerArg] = process.argv;
assert(['create', 'submit', 'reconcile', 'inspect'].includes(mode) && id, 'Usage: desk-executor.mjs create <operator-plan.json> | submit|reconcile|inspect <decision-id> [owner]');

const databaseUrl = process.env.MAKERMIND_DECISIONS_DATABASE_URL || process.env.MAKERMIND_VENUE_SHIFT_DATABASE_URL;
assert(databaseUrl, 'Set MAKERMIND_DECISIONS_DATABASE_URL.');
const owner = ownerArg || process.env.MAKERMIND_DECISIONS_OWNER;
assert(mode === 'create' || ACCOUNT.test(owner ?? ''), 'Pass the Hedera owner account ID.');
const executor = process.env.MAKERMIND_EXECUTOR_ID;
const privateKey = process.env.MAKERMIND_EXECUTOR_KEY;
const termsType = 'tuple(uint256 serial,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline)';
const abi = new Interface([
  `function executeReduction(uint256 nonce,${termsType} terms)`,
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
const coder = AbiCoder.defaultAbiCoder();

async function request(url, init = {}) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(12_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return response.json();
}
const mirror = (path) => request(`${MIRROR}/${path}`);
const executeCalldata = (decision) => abi.encodeFunctionData('executeReduction', [BigInt(decision.terms.nonce), termsOf(decision)]);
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
  const [[chainOwner], [executorNow], [withdrawOnly], [approved], mandate, [nonce], [nft], [manager]] = await Promise.all([
    call(address, 'owner'), call(address, 'executor'), call(address, 'withdrawOnly'), call(address, 'approvedReduction'),
    call(address, 'mandate'), call(address, 'reductionNonce'), call(address, 'positionNft'), call(address, 'positionManager'),
  ]);
  assert(sameAccount(chainOwner, decision.owner, account.evm_address), 'The named owner does not control this vault');
  assert(!withdrawOnly, 'Vault is withdraw-only');
  const serial = BigInt(decision.terms.serial);
  const [[holder], position] = await Promise.all([call(nft, 'ownerOf', [serial]), call(manager, 'positions', [serial])]);
  assert(getAddress(holder) === address, 'The selected position is outside vault custody');
  const [autoReduce, , maxBps, , , , , expiry] = mandate;
  const now = Date.now() / 1000;
  const positionLiquidity = position[5];
  assert(autoReduce && maxBps > 0n && Number(expiry) > now, 'The desk requires an active reduction mandate');
  assert(BigInt(decision.terms.liquidity) * 10_000n <= positionLiquidity * maxBps, 'The reduction exceeds the live size limit');
  assert(Number(decision.terms.deadline) > now && BigInt(decision.terms.deadline) <= expiry, 'The action deadline is outside the current mandate');
  return { address, chainOwner, executorNow, approved, nonce, positionLiquidity, maxBps, expiry };
}

async function enforceApproval(decision) {
  const checked = await reductionContext(decision);
  const executorAccount = await mirror(`accounts/${executor}`);
  assert(executorAccount?.account === executor && !executorAccount.deleted &&
    sameAccount(checked.executorNow, executor, executorAccount.evm_address), 'Restricted executor is not enabled on the vault');
  assert(checked.approved.toLowerCase() === digest(checked.address, BigInt(decision.terms.nonce), termsOf(decision)).toLowerCase(),
    'Owner approval is not active for the exact terms');
  return executorAccount;
}

async function reconcile(database, decision) {
  const transactionId = decision.submission?.transactionId;
  assert(transactionId, 'No journaled submission to reconcile');
  const receipt = await mirror(`contracts/results/${nativeId(transactionId)}`);
  if (!receipt) return null;
  assert(receipt.contract_id === decision.vault && receipt.function_parameters?.toLowerCase() === executeCalldata(decision).toLowerCase(),
    'The receipt does not match the journaled vault and reduction');
  const status = receipt.result === 'SUCCESS' ? 'SUCCESS' : 'FAILED';
  return reconcileDeskDecision(database.pool, { owner, id, receipt: {
    transactionId, status, hash: receipt.hash, block: receipt.block_number ?? null, timestamp: receipt.timestamp ?? null, result: receipt.result,
  } });
}

async function run(database) {
  if (mode === 'create') {
    const plan = JSON.parse(readFileSync(id, 'utf8'));
    const { terms, owner, vault, asset, scoreInput } = plan;
    const checked = await reductionContext({ owner, vault, terms });
    const exact = { serial: terms.serial, liquidity: terms.liquidity, amount0Min: terms.amount0Min,
      amount1Min: terms.amount1Min, deadline: terms.deadline, nonce: String(checked.nonce + 1n) };
    await rpc('eth_call', [{ from: checked.chainOwner, to: checked.address, data: approvalCalldata({ terms: exact }) }, 'latest']);
    return database.create({ owner, vault, asset, action: 'reduction', terms: exact, scoreInput,
      expiresAt: new Date(Number(exact.deadline) * 1000).toISOString(),
      mandate: { active: true, owner, vault, autoReduce: true, maxReductionBps: Number(checked.maxBps),
        positionLiquidity: String(checked.positionLiquidity), expiry: Number(checked.expiry) },
    }, { verifiedOperator: true });
  }

  const decision = await database.read({ owner, id });
  assert(decision, 'Unknown owner decision');
  if (mode === 'inspect') return decision;
  if (decision.receipt) return decision;
  if (decision.submission) {
    const settled = await reconcile(database, decision);
    if (settled) return settled;
  }
  assert(mode !== 'reconcile', 'The receipt is not indexed yet; retry reconciliation');
  assert(decision.proposal?.source === 'verified-testnet-operator', 'Create a fresh proposal from the trusted operator');
  assert(privateKey && ACCOUNT.test(executor), 'Set MAKERMIND_EXECUTOR_ID and MAKERMIND_EXECUTOR_KEY for submit');
  const executorAccount = await enforceApproval(decision);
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
        const tx = new ContractExecuteTransaction().setContractId(decision.vault).setGas(4_000_000)
          .setMaxTransactionFee(new Hbar(8)).setRegenerateTransactionId(false)
          .setFunctionParameters(Buffer.from(executeCalldata(decision).slice(2), 'hex'))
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
    // Submit the frozen signatures without an operator that could regenerate the ID.
    const relay = Client.forTestnet().setRequestTimeout(30_000).setMaxAttempts(3);
    try {
      const response = await transaction.execute(relay);
      assert(response.transactionId.toString() === saved.transactionId, 'Unexpected submitted transaction ID');
      return { state: 'submitted', transactionId: saved.transactionId };
    } finally {
      relay.close();
    }
  } finally {
    client.close();
  }
}

const database = openDeskDecisionStore(databaseUrl);
try {
  const result = await run(database);
  console.log(JSON.stringify(result, null, 2));
} finally {
  await database.close();
}
