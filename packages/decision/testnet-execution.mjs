import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Client, ContractExecuteTransaction, Hbar, PrivateKey, TopicMessageSubmitTransaction,
  TransactionReceiptQuery } from '@hiero-ledger/sdk';
import { AbiCoder, Interface, getAddress, keccak256 } from 'ethers';
import { replayDecision } from './replay.mjs';
import { saveSealedRecord } from './record-store.mjs';
import { canonical, sha256, signRecord, TRAIL_ORDER, verifyTrail } from './trail.mjs';
import { actionReference, checkCoordinatedAction, readCoordination } from './coordination.mjs';
import { scoringManifest } from './scoring-fingerprint.mjs';
import { withWorkerActivity } from './worker-activity.mjs';

const abi = new Interface([
  'function approveReduction(uint256 nonce,(uint256 serial,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline) terms)',
  'function executeReduction(uint256 nonce,(uint256 serial,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline) terms)',
  'function approvedReduction() view returns (bytes32)',
  'function withdrawOnly() view returns (bool)',
  'event PositionReduced(uint256 indexed serial,uint256 indexed nonce,uint128 removedLiquidity,(uint128 remainingLiquidity,uint256 amount0Decreased,uint256 amount1Decreased,uint256 amount0Collected,uint256 amount1Collected) result)',
]);
const managerAbi = new Interface([
  'function positions(uint256) view returns (address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)',
]);
const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const RELAY = 'https://testnet.hashio.io/api';
const ACCOUNT = /^0\.0\.\d+$/;

async function request(url, init = {}) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(12_000) });
  if (!response.ok) {
    if (response.status === 404) return null;
    throw new Error(`Hedera API returned ${response.status} for ${url}`);
  }
  return response.json();
}

async function rpc(method, params) {
  const response = await request(RELAY, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  if (!response || response.error) throw new Error(response?.error?.message ?? `No ${method} response`);
  return response.result;
}

async function call(contract, iface, name, args = [], block = 'latest') {
  const result = await rpc('eth_call', [{ to: contract, data: iface.encodeFunctionData(name, args) }, block]);
  return iface.decodeFunctionResult(name, result);
}

const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const mirror = (path) => request(`${MIRROR}/${path}`);
const contractResult = (id) => mirror(`contracts/results/${id.replace('@', '-').replace(/\.(\d{9})$/, '-$1')}`);
const solidityAddress = (id) => `0x${BigInt(id.split('.')[2]).toString(16).padStart(40, '0')}`;
const asMessage = (record) => JSON.parse(Buffer.from(record.message, 'base64').toString('utf8'));
const bounded = (value, message) => { if (!value) throw new Error(message); };

async function poll(find, what) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const found = await find();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 1100));
  }
  throw new Error(`Mirror Node has not confirmed ${what}. Retry the same operation.`);
}

function journal(path, value) {
  try {
    writeFileSync(path, canonical(value) + '\n', { flag: 'wx', flush: true, mode: 0o600 });
    return { record: value, created: true };
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return { record: read(path), created: false };
  }
}

function validatePlan(plan, fixture, selected) {
  for (const key of ['vault', 'topic', 'owner', 'executor', 'manager', 'nft']) {
    bounded(ACCOUNT.test(plan[key]), `Invalid ${key} in plan`);
  }
  bounded(plan.network === 'hedera:testnet' && plan.snapshotBlock === fixture.position.snapshotBlock &&
    plan.terms.serial === fixture.position.serial && plan.terms.liquidity === selected.removedLiquidity.toString(),
  'Plan does not match the selected testnet replay');
  const min0 = BigInt(plan.terms.amount0Min);
  const min1 = BigInt(plan.terms.amount1Min);
  bounded(min0 > 0n && min1 > 0n && min0 <= selected.collected.usdc && min1 <= selected.collected.stock &&
    Number.isSafeInteger(plan.terms.deadline) && /^\d+$/.test(plan.nonce), 'Invalid approved reduction terms');
}

async function balancesFor(account, fixture) {
  const ids = [fixture.pair.token0.id, fixture.pair.token1.id];
  return Promise.all(ids.map(async (id) => {
    const record = await mirror(`accounts/${account}/tokens?token.id=${id}`);
    const balance = record?.tokens.find((t) => t.token_id === id)?.balance;
    bounded(Number.isSafeInteger(balance), `Missing or unsupported balance for ${id} on ${account}`);
    return String(balance);
  }));
}

async function positionAt(plan, block = 'latest') {
  const state = await call(solidityAddress(plan.manager), managerAbi, 'positions', [plan.terms.serial], block);
  return { tokens: [state[0], state[1]], fee: Number(state[2]), ticks: [Number(state[3]), Number(state[4])],
    liquidity: state[5].toString() };
}

async function verifyApproval(plan, vault, expiryCheck) {
  const approval = await poll(() => contractResult(plan.approvalTx), 'the numbered owner approval');
  const owner = await mirror(`accounts/${plan.owner}`);
  const validFrom = [getAddress(owner.evm_address), getAddress(solidityAddress(plan.owner))];
  bounded(approval.result === 'SUCCESS' && getAddress(approval.to) === getAddress(vault) &&
    validFrom.includes(getAddress(approval.from)) &&
    approval.function_parameters === abi.encodeFunctionData('approveReduction', [plan.nonce, plan.terms]),
  'Owner approval receipt does not match the signed operation');
  if (expiryCheck) {
    const [approved] = await call(vault, abi, 'approvedReduction');
    const tuple = 'tuple(uint256 serial,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline)';
    const digest = keccak256(AbiCoder.defaultAbiCoder().encode(['uint256', 'address', 'bytes4', 'uint256', tuple],
      [296, vault, abi.getFunction('executeReduction').selector, plan.nonce, plan.terms]));
    const [withdrawOnly] = await call(vault, abi, 'withdrawOnly');
    bounded(!withdrawOnly && approved === digest && Date.now() / 1000 < plan.terms.deadline,
      'Vault is withdraw-only or approval is no longer active');
  }
  return approval;
}

async function publish(plan, context, key, client, path, type, payload) {
  const signed = signRecord(context, type, payload, key);
  const tx = new TopicMessageSubmitTransaction().setTopicId(plan.topic).setMaxChunks(1)
    .setMaxTransactionFee(new Hbar(1)).setMessage(canonical(signed)).freezeWith(client);
  const saved = journal(`${path}.${type}.json`, { body: { ...context, type, payload }, transactionId: tx.transactionId.toString() });
  bounded(canonical(saved.record.body) === canonical({ ...context, type, payload }), `Journal disagrees with ${type}`);
  if (saved.created) await tx.execute(client);
  const receipt = await new TransactionReceiptQuery().setTransactionId(saved.record.transactionId).execute(client);
  const sequence = receipt.topicSequenceNumber.toString();
  saveSealedRecord(signed, { topic: plan.topic, sequence });
  return sequence;
}

async function evidenceFromMirror(topic, sequences) {
  return Promise.all(sequences.map(async (sequence) => {
    const record = await poll(() => mirror(`topics/${topic}/messages/${sequence}`), `topic sequence ${sequence}`);
    return { sequence, message: asMessage(record), payer: record.payer_account_id };
  }));
}

async function run(mode, planPath, suppliedPlan) {
  bounded(['submit', 'reconcile', 'verify', 'inspect'].includes(mode) && planPath,
    'Use testnet-execution.mjs submit|reconcile|verify <local-plan.json>');
  const plan = suppliedPlan ?? read(planPath);
  const fixtureName = plan.fixtureName ?? 'saucerswap-replay.json';
  bounded(/^[a-z0-9-]+\.json$/.test(fixtureName), 'Invalid replay fixture name');
  const fixture = read(new URL(`./fixtures/${fixtureName}`, import.meta.url));
  const scenario = fixture.scenarios.find((item) => item.id === plan.scenario);
  bounded(scenario, 'Unknown replay scenario');
  const evaluate = () => replayDecision(fixture, scenario);
  const decision = mode === 'submit' ? await withWorkerActivity({ actor: 'Quant engine', owner: plan.owner, decisionId: actionReference(plan),
    task: 'scoring liquidity alternatives' }, evaluate) : evaluate();
  const selected = decision.alternatives.find((item) => item.id === decision.decision);
  bounded(decision.verdict.valid && selected.removedLiquidity > 0n, 'Replay did not select an actionable reduction');
  validatePlan(plan, fixture, selected);
  bounded(await rpc('eth_chainId', []) === '0x128', 'Hedera testnet chain ID required');

  const context = { v: 1, network: plan.network, vault: plan.vault, mode: 'replay-to-testnet', signer: plan.executor,
    mandateVersion: fixture.id, nonce: plan.nonce, expiry: plan.terms.deadline, evidenceHash: sha256({ fixture, decision }) };
  const resultPath = `${planPath}.result.json`;
  const topic = await mirror(`topics/${plan.topic}`);
  const executor = await mirror(`accounts/${plan.executor}`);
  bounded(topic?.submit_key?._type === 'ECDSA_SECP256K1' && topic.submit_key.key === executor?.key?.key,
    'The topic submit key must match the testnet executor');
  const verify = async (report) => {
    bounded(report.context.evidenceHash === context.evidenceHash, 'Report evidence hash differs from local replay');
    const records = await evidenceFromMirror(plan.topic, report.sequences);
    bounded(records.every(({ payer }) => payer === plan.executor), 'Unexpected HCS message payer');
    const verified = verifyTrail(records, context, topic.submit_key.key);
    const vaultAddress = (await mirror(`contracts/${plan.vault}`)).evm_address;
    const [ownerApproval, reduction] = await Promise.all([
      verifyApproval(plan, vaultAddress, false),
      poll(() => contractResult(report.txId), 'the published reduction receipt'),
    ]);
    bounded(verified.decision === decision.decision && records[2].message.payload.txHash === ownerApproval.hash &&
      reduction.hash === verified.receipt && reduction.hash === report.txHash && reduction.result === 'SUCCESS' &&
      getAddress(reduction.to) === getAddress(vaultAddress) &&
      reduction.function_parameters === abi.encodeFunctionData('executeReduction', [plan.nonce, plan.terms]),
    'HCS decision or approval differs from its testnet receipt');
    if (plan.coordination) {
      const { proposal, verdict, topic: connectionTopic } = await readCoordination(plan, reduction.timestamp);
      const [executedAt] = reduction.timestamp.split('.');
      checkCoordinatedAction(plan, proposal, verdict, Number(executedAt));
      return { ...verified, coordination: { topic: connectionTopic, proposal: proposal.sequence, verdict: verdict.sequence } };
    }
    return verified;
  };
  if (mode === 'verify' || mode === 'inspect') {
    const report = read(resultPath);
    const verified = await verify(report);
    if (mode === 'verify') return { ...verified, sequences: report.sequences };
    const receipt = await contractResult(report.txId);
    const block = BigInt(receipt.block_number);
    const [before, after] = await Promise.all([positionAt(plan, `0x${(block - 1n).toString(16)}`),
      positionAt(plan, `0x${block.toString(16)}`)]);
    const lowered = receipt.logs.filter((record) => record.address.toLowerCase() === solidityAddress(plan.vault))
      .map((record) => abi.parseLog(record)).find((record) => record?.name === 'PositionReduced')?.args;
    bounded(lowered?.serial.toString() === plan.terms.serial && lowered.nonce.toString() === plan.nonce &&
      lowered.removedLiquidity === BigInt(plan.terms.liquidity) && lowered.result.remainingLiquidity.toString() === after.liquidity &&
      BigInt(before.liquidity) - BigInt(after.liquidity) === lowered.removedLiquidity && before.fee === after.fee &&
      canonical(before.tokens) === canonical(after.tokens) && canonical(before.ticks) === canonical(after.ticks) &&
      after.liquidity === report.after.liquidity && before.liquidity === report.before.liquidity,
    'Hedera snapshots do not verify the settled reduction');
    return { network: plan.network, owner: plan.owner, vault: plan.vault, serial: plan.terms.serial,
      transactionId: report.txId, transactionHash: receipt.hash, block: block.toString(), beforeLiquidity: before.liquidity,
      afterLiquidity: after.liquidity, topic: plan.topic, sequence: report.sequences.at(-1) };
  }
  if (mode === 'reconcile') {
    try {
      const report = read(resultPath);
      console.log(canonical({ ...report, verified: await verify(report) }));
      return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const txPath = `${planPath}.reduction.json`;
  if (mode === 'submit') {
    try {
      const previous = read(txPath);
      bounded(canonical(previous.context) === canonical(context), 'The saved submission belongs to a different decision');
      console.log(canonical({ txId: previous.txId, phase: 'recorded-for-reconciliation', sentNow: false }));
      return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const { proposal, verdict } = await readCoordination(plan);
    checkCoordinatedAction(plan, proposal, verdict, Math.floor(Date.now() / 1000));
  }

  const key = PrivateKey.fromStringECDSA(process.env.MAKERMIND_EXECUTOR_KEY ?? '');
  bounded(key.publicKey.toStringRaw() === topic.submit_key.key, 'Configured executor key does not match the topic');
  const vault = (await mirror(`contracts/${plan.vault}`)).evm_address;
  const approval = await verifyApproval(plan, vault, mode === 'submit');
  const client = Client.forTestnet().setOperator(plan.executor, key).setRequestTimeout(30_000).setMaxAttempts(3);
  try {
    if (mode === 'submit') {
      const [position, balances, nft] = await Promise.all([positionAt(plan), balancesFor(plan.vault, fixture),
        mirror(`tokens/${plan.nft}/nfts/${plan.terms.serial}`)]);
      bounded(position.liquidity === fixture.position.liquidity && canonical(position.ticks) === canonical(decision.ticks) &&
        position.fee === 3000 && getAddress(position.tokens[0]) === getAddress(solidityAddress(fixture.pair.token0.id)) &&
        getAddress(position.tokens[1]) === getAddress(solidityAddress(fixture.pair.token1.id)) && nft.account_id === plan.vault,
      'Position or custody changed since the replay snapshot');
      const steps = [
        ['PROPOSAL', { action: decision.decision, scenario: decision.scenario, block: decision.snapshotBlock,
          candidates: decision.alternatives.map(({ id, versusHold }) => [id, versusHold.toString()]),
          quant: scoringManifest() }],
        ['RISK_VERDICT', { selected: decision.decision, markAccepted: decision.verdict.valid, ownerApprovalRequired: true,
          vetoes: decision.alternatives.filter(({ veto }) => veto).map(({ id, veto: reason }) => ({ id, reason })) }],
        ['OWNER_APPROVAL', { serial: plan.terms.serial, units: plan.terms.liquidity, txHash: approval.hash }],
      ];
      const sequences = [];
      for (const [type, payload] of steps) sequences.push(await publish(plan, context, key, client, planPath, type, payload));

      const tx = new ContractExecuteTransaction().setContractId(plan.vault).setGas(4_000_000).setMaxTransactionFee(new Hbar(8))
        .setFunctionParameters(Buffer.from(abi.encodeFunctionData('executeReduction', [plan.nonce, plan.terms]).slice(2), 'hex'))
        .freezeWith(client);
      const saved = journal(txPath, { context, sequences, position, balances, recipient: plan.vault,
        txId: tx.transactionId.toString() });
      bounded(canonical(saved.record.context) === canonical(context), 'The saved submission belongs to a different decision');
      if (saved.created) await tx.execute(client);
      console.log(canonical({ txId: saved.record.txId, phase: 'recorded-for-reconciliation', sentNow: saved.created }));
      return;
    }

    const previous = read(txPath);
    bounded(canonical(previous.context) === canonical(context), 'The saved submission belongs to a different decision');
    const receipt = await poll(() => contractResult(previous.txId), 'the saved reduction');
    bounded(receipt.result === 'SUCCESS' && getAddress(receipt.to) === getAddress(vault), `Saved reduction ended with ${receipt.result}`);
    const logs = receipt.logs.flatMap((log) => {
      if (log.address?.toLowerCase() !== vault.toLowerCase()) return [];
      const event = abi.parseLog(log);
      return event?.name === 'PositionReduced' ? [event.args] : [];
    });
    bounded(logs.length === 1, 'Expected one reduction event');
    const event = logs[0];
    bounded(event.serial.toString() === plan.terms.serial && event.nonce.toString() === plan.nonce &&
      event.removedLiquidity.toString() === plan.terms.liquidity && event.result.remainingLiquidity === selected.remainingLiquidity &&
      event.result.amount0Collected === selected.collected.usdc && event.result.amount1Collected === selected.collected.stock,
    'Settlement disagrees with the replay quote');
    const amount0 = event.result.amount0Collected.toString();
    const amount1 = event.result.amount1Collected.toString();
    const recipient = previous.recipient ?? plan.owner;
    const expectedBalances = [amount0, amount1].map((amount, i) => (BigInt(previous.balances[i]) + BigInt(amount)).toString());
    const balances = await poll(async () => {
      const observed = await balancesFor(recipient, fixture);
      return canonical(observed) === canonical(expectedBalances) ? observed : null;
    }, 'collection recipient balances');
    const position = await positionAt(plan, `0x${BigInt(receipt.block_number).toString(16)}`);
    bounded(position.liquidity === selected.remainingLiquidity.toString() && canonical(position.ticks) === canonical(decision.ticks),
      'Settled position does not match the reduction event');
    const seq = await publish(plan, context, key, client, planPath, 'EXEC_RECEIPT', {
      status: 'SUCCESS', serial: plan.terms.serial, units: plan.terms.liquidity, txHash: receipt.hash,
      remaining: position.liquidity, received: [amount0, amount1],
    });
    const report = { context, topic: plan.topic, recipient, sequences: [...previous.sequences, seq], txId: previous.txId,
      txHash: receipt.hash, before: { liquidity: previous.position.liquidity, balances: previous.balances },
      after: { liquidity: position.liquidity, balances }, collected: [amount0, amount1], hashscan: `https://hashscan.io/testnet/transaction/${receipt.hash}` };
    const verified = await verify(report);
    journal(resultPath, report);
    console.log(canonical({ ...report, verified }));
  } finally {
    client.close();
  }
}

export const inspectTestnetReduction = (planPath) => run('inspect', planPath);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, planPath] = process.argv;
  try {
    const write = ['submit', 'reconcile'].includes(mode) && planPath;
    const plan = write ? read(planPath) : null;
    const result = write ? await withWorkerActivity({ actor: 'Executor', owner: plan.owner, decisionId: actionReference(plan),
      task: mode === 'submit' ? 'submitting the approved reduction' : 'reconciling the reduction receipt' },
    () => run(mode, planPath, plan)) : await run(mode, planPath);
    if (result) console.log(canonical(result));
  } catch (error) {
    console.error(error.status?.toString() ?? error.message);
    process.exitCode = 1;
  }
}
