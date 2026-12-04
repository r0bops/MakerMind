import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { AbiCoder, Interface, Wallet, ZeroAddress, keccak256, toQuantity } from 'ethers';
import { AccountAllowanceApproveTransaction, Hbar, PrivateKey, TransferTransaction } from '@hiero-ledger/sdk';
import { estimateVolatility } from './market-signals.mjs';
import { positionAmounts } from './pool-price.mjs';
import { planRangeChange } from './range-policy.mjs';
import { MINT_TERMS as ENTRY, RANGE_ABI } from './range-receipt.mjs';
import { loadRecordedMarkets } from './recorded-market.mjs';
import { call, clientFor, execute, hexAddress, mirror, payerClient, protocolValue, read, rpc, send, txRecord, until,
  write } from './testnet-market-replay.mjs';

const MANAGER_ID = '0.0.1308184';
const COLLECTION_ID = '0.0.1310436';
const MANAGER = hexAddress(MANAGER_ID);
const NFT = hexAddress(COLLECTION_ID);
const FEE_CAP = 150_000_000n;
const SEED_CAP = 5_000_000n;
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/hedera-depeg-market-run.json', import.meta.url), 'utf8'));
const TOKENS = [FIXTURE.base, FIXTURE.quote].map(hexAddress);
const vaultAbi = new Interface([
  ...RANGE_ABI,
  'function associateAssets()', 'function setExecutor(address)', 'function startHeartbeat(uint256)',
  'function withdrawInventory(uint256,uint256)', 'function withdrawPosition(uint256)', 'function mintNonce() view returns (uint256)',
  'function rangeChangeNonce() view returns (uint256)', 'function withdrawOnly() view returns (bool)',
  'function heartbeatEpoch() view returns (uint256)', 'function approvedRangeChange() view returns (bytes32)',
  `function approveMint(uint256 nonce,${ENTRY} terms)`, `function executeMint(uint256 nonce,${ENTRY} terms) payable`,
  'event PositionMinted(uint256 indexed serial,uint256 indexed nonce,uint128 liquidity,uint256 amount0,uint256 amount1)',
]);
const poolAbi = new Interface([
  'function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)', 'function tickSpacing() view returns (int24)',
]);
const positionAbi = new Interface([
  'function positions(uint256) view returns (address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)',
]);
const tokenAbi = new Interface(['function balanceOf(address) view returns (uint256)', 'function ownerOf(uint256) view returns (address)']);
const HIGH = '2023-03-11T04:00:00Z';
const LOW = '2023-03-10T17:00:00Z';
const SCENARIOS = [
  { name: 'widen', forecastAt: HIGH, mintOpen: true, additionalFees: 0.1, expected: 'WIDEN' },
  { name: 'narrow', forecastAt: LOW, mintOpen: true, additionalFees: 0.1, expected: 'NARROW' },
  { name: 'expensive', forecastAt: LOW, mintOpen: true, additionalFees: 0.05, expected: 'COST_EXCEEDS_ADDITIONAL_FEES' },
  { name: 'closed', forecastAt: LOW, mintOpen: false, additionalFees: 0.75, expected: 'BUY_LIQUIDITY_ABOVE_CLOSED_ANCHOR' },
  { name: 'recenter', forecastAt: LOW, mintOpen: true, additionalFees: 0.75, expected: 'RECENTER' },
];
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const permit = (value) => value * 98n / 100n;
const EMPTY_APPROVAL = '0x' + '0'.repeat(64);
const sqrtPriceAtTick = (tick) => BigInt(Math.floor(Math.exp(Math.log1p(0.0001) * tick / 2) * 2 ** 96));

function entryTerms(target, available, sqrtPrice, deadline) {
  const bounds = [sqrtPriceAtTick(target.lower), sqrtPriceAtTick(target.upper)];
  const unit = 10n ** 22n;
  const amounts = positionAmounts(unit, sqrtPrice, ...bounds);
  assert(amounts.every((amount) => amount > 0n), 'Proof requires both tokens in the target range');
  const budget = amounts.map((amount, i) => available[i] * unit / amount);
  const liquidity = budget[0] < budget[1] ? budget[0] : budget[1];
  const minimums = positionAmounts(liquidity, sqrtPrice, ...bounds).map(permit);
  assert(minimums.every((amount) => amount > 0n), 'Insufficient range inventory');
  return [target.lower, target.upper, ...available, ...minimums, FEE_CAP * 10_000_000_000n, deadline];
}

function evaluateScenario(scenario, market, position, tick, spacing) {
  const forecast = estimateVolatility(market.reference, Date.parse(scenario.forecastAt));
  assert(forecast, 'Historical forecast is unavailable');
  const input = { position: { lower: position.lower, upper: position.upper }, spotTick: Number(tick), spacing: Number(spacing),
    hourlySigma: forecast.hourlySigma, mintOpen: scenario.mintOpen, anchorTick: -300,
    additionalFees: scenario.additionalFees, totalCost: 0.6 };
  const decision = planRangeChange(input);
  assert((decision.reason ?? decision.action) === scenario.expected, `The pool snapshot no longer supports the ${scenario.name} rehearsal`);
  return { input, decision };
}

async function readPosition(serial, block) {
  const [token0, token1, fee, lower, upper, liquidity] = await call(MANAGER, positionAbi, 'positions', [serial], {}, block);
  assert(token0.toLowerCase() === TOKENS[0] && token1.toLowerCase() === TOKENS[1] && Number(fee) === FIXTURE.fee,
    'Position does not match the isolated replay pool');
  return { lower: Number(lower), upper: Number(upper), liquidity: liquidity.toString() };
}

async function vaultBalances(vault, block) {
  return Promise.all(TOKENS.map(async (token) => (await call(token, tokenAbi, 'balanceOf', [vault], {}, block))[0]));
}

async function indexed(id) {
  return until(() => txRecord(id), id);
}

async function assertFundedExecutor(client) {
  const { balance } = await mirror(`accounts/${client.operatorAccountId}`);
  assert(balance.balance >= 700_000_000, 'A funded testnet executor is required for a new range transaction');
}

function vaultEvent(receipt, event) {
  assert(receipt.result === 'SUCCESS', `Transaction ${receipt.hash} failed`);
  const addresses = [receipt.to, receipt.address].filter(Boolean).map((address) => address.toLowerCase());
  const parsed = receipt.logs.filter((log) => addresses.includes(log.address.toLowerCase()))
    .map((log) => vaultAbi.parseLog(log)).filter((log) => log?.name === event);
  assert(parsed.length === 1, `Expected one ${event} event`);
  return parsed[0].args;
}

async function action(prefix, label, client, vault, method, args, gas = 250_000, value = 0n) {
  const existing = read(`${prefix}.${label}.json`);
  if (existing) {
    assert((await indexed(existing.txId)).result === 'SUCCESS', `Prior attempt ${label} did not settle successfully`);
    return existing;
  }
  const data = vaultAbi.encodeFunctionData(method, args);
  // Mirror simulation cannot read the new HTS NFT during mint, so use the bounded native gas limit for those calls.
  if (gas >= 600_000 && method !== 'executeMint' && method !== 'executeRangeChange') {
    const actor = await mirror(`accounts/${client.operatorAccountId}`);
    const estimated = Number(await rpc('eth_estimateGas', [{ from: actor.evm_address, to: hexAddress(vault), data,
      value: toQuantity(value * 10_000_000_000n) }]));
    gas = Math.max(gas, Math.ceil(estimated * 1.15));
    assert(gas <= 6_000_000, `Gas estimate exceeds the range rehearsal limit for ${label}`);
  }
  return send(prefix, label, client, () => execute(vault, data, gas, 10, value));
}

async function setup(prefix, owner, ownerInfo, wallet, executor, executorInfo) {
  let deployment = read(`${prefix}.deployment.json`);
  if (!deployment) {
    const bytecode = JSON.parse(readFileSync(new URL('../foundry/out/MandateVault.sol/MandateVault.json', import.meta.url), 'utf8')).bytecode.object;
    const args = AbiCoder.defaultAbiCoder().encode(['address', 'address', 'address', 'address', 'address', 'uint24'],
      [ownerInfo.evm_address, ...TOKENS, NFT, MANAGER, FIXTURE.fee]);
    let intent = read(`${prefix}.deployment-intent.json`);
    if (!intent) {
      const data = bytecode + args.slice(2);
      const [estimate, gasPrice, nonce] = await Promise.all([
        rpc('eth_estimateGas', [{ from: wallet.address, data }]), rpc('eth_gasPrice', []),
        rpc('eth_getTransactionCount', [wallet.address, 'pending']),
      ]);
      const limit = BigInt(estimate) * 11n / 10n;
      assert(limit * BigInt(gasPrice) <= 10n * 10n ** 18n, 'Estimated deployment exceeds the 10 test HBAR budget');
      const signed = await wallet.signTransaction({ type: 0, chainId: 296, nonce: Number(nonce), data, gasLimit: limit, gasPrice });
      intent = { hash: keccak256(signed) };
      write(`${prefix}.deployment-intent.json`, intent);
      assert(await rpc('eth_sendRawTransaction', [signed]) === intent.hash, 'Deployment identifier mismatch');
    }
    const receipt = await until(async () => await rpc('eth_getTransactionReceipt', [intent.hash]), intent.hash);
    assert(receipt.status === '0x1' && receipt.contractAddress, 'Range vault deployment reverted');
    const entity = await until(() => mirror(`contracts/${receipt.contractAddress}`), receipt.contractAddress);
    deployment = { vault: entity.contract_id, deployment: intent.hash };
    write(`${prefix}.deployment.json`, deployment);
  }
  const { vault } = deployment;
  if (!read(`${prefix}.fund.json`)) {
    await assertFundedExecutor(executor);
    await send(prefix, 'fund', executor, () => new TransferTransaction()
      .addHbarTransfer(executorInfo.account, new Hbar(-2)).addHbarTransfer(vault, new Hbar(2)).setMaxTransactionFee(new Hbar(2)));
  }
  await action(prefix, 'associate-assets', owner, vault, 'associateAssets', [], 3_200_000);
  await action(prefix, 'executor', owner, vault, 'setExecutor', [executorInfo.evm_address]);
  if (!read(`${prefix}.allowance.json`)) {
    await send(prefix, 'allowance', owner, () => {
      const tx = new AccountAllowanceApproveTransaction().setMaxTransactionFee(new Hbar(2));
      for (const token of [FIXTURE.base, FIXTURE.quote]) tx.approveTokenAllowance(token, ownerInfo.account, vault, SEED_CAP);
      return tx;
    });
  }
  return deployment;
}

async function armIfStale(prefix, owner, vault) {
  const address = hexAddress(vault);
  const [[withdrawOnly], [epoch]] = await Promise.all([
    call(address, vaultAbi, 'withdrawOnly'), call(address, vaultAbi, 'heartbeatEpoch'),
  ]);
  if (withdrawOnly) await action(prefix, `arm-epoch-${epoch}`, owner, vault, 'startHeartbeat', [600], 2_200_000);
}

async function seed(prefix, vault, owner, executor) {
  const previous = read(`${prefix}.seed-mint.json`);
  if (previous) return openingFromReceipt(previous.txId);
  await assertFundedExecutor(executor);
  await armIfStale(prefix, owner, vault);
  let entry = read(`${prefix}.seed-terms.json`);
  if (!entry) {
    const [[price, spot], [nonce]] = await Promise.all([call(FIXTURE.pool, poolAbi, 'slot0'), call(hexAddress(vault), vaultAbi, 'mintNonce')]);
    assert(spot > -300n && spot < -180n, 'Isolated pool is outside the range rehearsal window');
    entry = { nonce: nonce + 1n, terms: entryTerms({ lower: -420, upper: 420 }, [SEED_CAP, SEED_CAP], price,
      Math.floor(Date.now() / 1000) + 240) };
    write(`${prefix}.seed-terms.json`, entry);
  }
  await action(prefix, 'seed-approval', owner, vault, 'approveMint', [entry.nonce, entry.terms]);
  const opened = await action(prefix, 'seed-mint', executor, vault, 'executeMint', [entry.nonce, entry.terms], 4_000_000,
    await protocolValue('mintFee', FEE_CAP));
  return openingFromReceipt(opened.txId);
}

async function openingFromReceipt(transaction) {
  const receipt = await indexed(transaction);
  const event = vaultEvent(receipt, 'PositionMinted');
  return { serial: event.serial.toString(), transaction, block: receipt.block_number };
}

export function rangePlanStillUsable(plan, { timestamp, nonce, approval, approvalSubmitted }) {
  if (plan.terms.some((terms) => BigInt(terms.at(-1)) <= timestamp)) return false;
  if (approvalSubmitted) return BigInt(plan.nonce) === nonce && approval !== EMPTY_APPROVAL;
  return BigInt(plan.nonce) === nonce + 1n;
}

async function completeRangeStep(prefix, scenario, market, serial, spacing, vault, owner, executor) {
  const address = hexAddress(vault);
  for (let attempt = 0; ; attempt++) {
    const label = attempt === 0 ? scenario.name : `${scenario.name}-retry-${attempt}`;
    const planPath = `${prefix}.${label}-plan.json`;
    let plan = read(planPath);
    const savedExecution = read(`${prefix}.${label}-execute.json`);
    const savedApproval = read(`${prefix}.${label}-approval.json`);

    if (savedExecution) {
      assert(plan?.serial === serial && savedApproval?.txId, 'Journaled range execution is missing its plan or approval');
      // A submitted execution must be reconciled before another plan is considered.
      const receipt = await indexed(savedExecution.txId);
      const changed = vaultEvent(receipt, 'RangeChanged');
      return { ...plan, approval: savedApproval.txId, execution: savedExecution.txId, newSerial: changed.newSerial.toString() };
    }
    if (plan?.decision.action === 'HOLD') return plan;

    if (savedApproval && (await indexed(savedApproval.txId)).result !== 'SUCCESS') continue;
    if (scenario.expected === 'WIDEN' || scenario.expected === 'NARROW' || scenario.expected === 'RECENTER') {
      await assertFundedExecutor(executor);
      await armIfStale(prefix, owner, vault);
    }
    const start = await rpc('eth_getBlockByNumber', ['latest', false]);
    const startBlock = start.number;
    const timestamp = BigInt(start.timestamp);
    if (plan) {
      assert(plan.serial === serial, 'Range plan does not match the previous settled position');
      const [[nonce], [approval]] = await Promise.all([
        call(address, vaultAbi, 'rangeChangeNonce', [], {}, startBlock),
        call(address, vaultAbi, 'approvedRangeChange', [], {}, startBlock),
      ]);
      if (!rangePlanStillUsable(plan, { timestamp, nonce, approval, approvalSubmitted: Boolean(savedApproval) })) continue;
    } else {
      const [[price, tick], position] = await Promise.all([call(FIXTURE.pool, poolAbi, 'slot0', [], {}, startBlock),
        readPosition(serial, startBlock)]);
      const { input, decision } = evaluateScenario(scenario, market, position, tick, spacing);
      plan = { ...scenario, startBlock, serial, input, decision };
      if (decision.action !== 'HOLD') {
        const [nonce] = await call(address, vaultAbi, 'rangeChangeNonce', [], {}, startBlock);
        const deadline = timestamp + 150n;
        const amounts = positionAmounts(BigInt(position.liquidity), price, sqrtPriceAtTick(position.lower),
          sqrtPriceAtTick(position.upper)).map(permit);
        plan.nonce = nonce + 1n;
        plan.terms = [[serial, position.liquidity, ...amounts, deadline], entryTerms(decision.target, amounts, price, deadline)];
      }
      write(planPath, plan);
    }
    if (plan.decision.action === 'HOLD') return plan;

    const args = [plan.nonce, plan.terms];
    const approved = await action(prefix, `${label}-approval`, owner, vault, 'approveRangeChange', args);
    const executed = await action(prefix, `${label}-execute`, executor, vault, 'executeRangeChange', args, 5_000_000,
      await protocolValue('mintFee', FEE_CAP));
    const changed = vaultEvent(await indexed(executed.txId), 'RangeChanged');
    return { ...plan, approval: approved.txId, execution: executed.txId, newSerial: changed.newSerial.toString() };
  }
}

async function rehearsal(prefix, marketFolder, ownerFile) {
  const previous = read(`${prefix}.proof.json`);
  if (previous) return previous;
  const market = loadRecordedMarkets(marketFolder)['usdc-depeg-2023-03'];
  const ownerInfo = await mirror(`accounts/${FIXTURE.operator}`);
  const key = PrivateKey.fromStringECDSA(read(ownerFile));
  const wallet = new Wallet('0x' + key.toStringRaw());
  assert(ownerInfo.key.key === key.publicKey.toStringRaw() && ownerInfo.evm_address.toLowerCase() === wallet.address.toLowerCase(),
    'Replay owner key does not match the test account');
  const { client: executor, info: executorInfo } = await payerClient();
  assert(executorInfo.account !== ownerInfo.account, 'A separate testnet executor is required');
  const owner = clientFor(FIXTURE.operator, key);
  try {
    const deployment = await setup(prefix, owner, ownerInfo, wallet, executor, executorInfo);
    const { vault } = deployment;
    const vaultAddress = hexAddress(vault);
    const opening = await seed(prefix, vault, owner, executor);
    const [spacing] = await call(FIXTURE.pool, poolAbi, 'tickSpacing');
    let serial = opening.serial;
    const steps = [];
    for (const scenario of SCENARIOS) {
      const step = await completeRangeStep(prefix, scenario, market, serial, spacing, vault, owner, executor);
      steps.push(step);
      serial = step.newSerial ?? serial;
    }
    const result = { network: 'hedera:testnet', owner: ownerInfo.account, executor: executorInfo.account, ...deployment, opening, steps };
    await verify(result, marketFolder);
    const revoke = await action(prefix, 'revoke', owner, vault, 'setExecutor', [ZeroAddress]);
    const [balance0, balance1] = await vaultBalances(vaultAddress, 'latest');
    const inventory = await action(prefix, 'recover-idle', owner, vault, 'withdrawInventory', [balance0, balance1], 600_000);
    const exit = await action(prefix, 'recover-nft', owner, vault, 'withdrawPosition', [serial], 600_000);
    const proof = { ...result, recovery: { revoke: revoke.txId, inventory: inventory.txId, position: exit.txId } };
    write(`${prefix}.proof.json`, proof);
    return proof;
  } finally {
    owner.close();
    executor.close();
  }
}

async function verify(report, marketFolder) {
  assert(report.network === 'hedera:testnet' && report.steps.length === SCENARIOS.length && await rpc('eth_chainId', []) === '0x128',
    'Wrong proof network or range decision count');
  const market = loadRecordedMarkets(marketFolder)['usdc-depeg-2023-03'];
  const [spacing] = await call(FIXTURE.pool, poolAbi, 'tickSpacing');
  const vault = hexAddress(report.vault);
  const [owner, executor, vaultRecord] = await Promise.all([
    mirror(`accounts/${report.owner}`), mirror(`accounts/${report.executor}`), mirror(`contracts/${report.vault}`),
  ]);
  const vaultAddresses = [vault, vaultRecord.evm_address.toLowerCase()];
  const actors = [owner, executor].map((account) => [hexAddress(account.account), account.evm_address.toLowerCase()]);
  const seedReceipt = await indexed(report.opening.transaction);
  const seed = vaultEvent(seedReceipt, 'PositionMinted');
  assert(seed.serial.toString() === report.opening.serial && vaultAddresses.includes(seedReceipt.to.toLowerCase()), 'Opening receipt differs from proof');
  let serial = report.opening.serial;
  for (const [i, step] of report.steps.entries()) {
    const [[, tick], position] = await Promise.all([call(FIXTURE.pool, poolAbi, 'slot0', [], {}, step.startBlock),
      readPosition(serial, step.startBlock)]);
    const result = evaluateScenario(SCENARIOS[i], market, position, tick, spacing);
    assert(step.name === SCENARIOS[i].name && step.forecastAt === SCENARIOS[i].forecastAt && step.serial === serial &&
      JSON.stringify(result.input) === JSON.stringify(step.input) && JSON.stringify(result.decision) === JSON.stringify(step.decision),
    'Range forecast or historical pool snapshot differs');
    if (step.decision.action === 'HOLD') {
      assert(!step.execution && ['COST_EXCEEDS_ADDITIONAL_FEES', 'BUY_LIQUIDITY_ABOVE_CLOSED_ANCHOR'].includes(step.decision.reason),
        'Declined action has unexpected execution evidence');
      continue;
    }
    const [approval, execution] = await Promise.all([step.approval, step.execution].map(indexed));
    assert(actors[0].includes(approval.from.toLowerCase()) && actors[1].includes(execution.from.toLowerCase()) &&
      [approval, execution].every((tx) => tx.result === 'SUCCESS' && vaultAddresses.includes(tx.to.toLowerCase())) && approval.timestamp < execution.timestamp &&
      approval.function_parameters === vaultAbi.encodeFunctionData('approveRangeChange', [step.nonce, step.terms]) &&
      execution.function_parameters === vaultAbi.encodeFunctionData('executeRangeChange', [step.nonce, step.terms]),
    'Approval or execution differs from exact terms');
    const changed = vaultEvent(execution, 'RangeChanged');
    const at = toQuantity(execution.block_number);
    const [oldRange, newRange, balances, before, [nftOwner]] = await Promise.all([
      readPosition(serial, at), readPosition(step.newSerial, at), vaultBalances(vault, at), vaultBalances(vault, step.startBlock),
      call(NFT, tokenAbi, 'ownerOf', [step.newSerial], {}, at),
    ]);
    assert(changed.oldSerial.toString() === serial && changed.newSerial.toString() === step.newSerial &&
      oldRange.liquidity === '0' && changed.newLiquidity.toString() === newRange.liquidity &&
      newRange.lower === step.decision.target.lower && newRange.upper === step.decision.target.upper && vaultAddresses.includes(nftOwner.toLowerCase()) &&
      balances[0] === before[0] + changed.collected0 - changed.deposited0 && balances[1] === before[1] + changed.collected1 - changed.deposited1,
    'Range liquidity, custody or balances differ from settlement');
    serial = step.newSerial;
  }
  return { vault: report.vault, actions: report.steps.map((step) => [step.decision.action, step.decision.reason ?? step.execution]), finalSerial: serial };
}

async function preview(seedTx, marketFolder) {
  const market = loadRecordedMarkets(marketFolder)['usdc-depeg-2023-03'];
  const seedReceipt = await indexed(seedTx);
  const seed = vaultEvent(seedReceipt, 'PositionMinted');
  const block = toQuantity(seedReceipt.block_number);
  const [[, tick], [spacing], opening] = await Promise.all([
    call(FIXTURE.pool, poolAbi, 'slot0', [], {}, block), call(FIXTURE.pool, poolAbi, 'tickSpacing', [], {}, block),
    readPosition(seed.serial, block),
  ]);
  const decisions = [];
  let position = opening;
  for (const scenario of SCENARIOS) {
    const { input, decision } = evaluateScenario(scenario, market, position, tick, spacing);
    decisions.push({ scenario: scenario.name, forecastAt: scenario.forecastAt, ...input, ...decision });
    if (decision.action !== 'HOLD') position = decision.target;
  }
  return { mode: 'range-plan-preview', vault: seedReceipt.contract_id, seed: seedReceipt.hash, serial: seed.serial.toString(), opening, decisions };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , mode, path, data, ownerFile] = process.argv;
  if (!path || !data || !['run', 'verify', 'preview'].includes(mode) || (mode === 'run' && !ownerFile)) {
    throw new Error('Usage: testnet-range-proof.mjs run <journal prefix> <data folder> <local owner key file> | verify <proof> <data folder> | preview <seed transaction ID> <data folder>');
  }
  const result = mode === 'preview' ? await preview(path, data) :
    await verify(mode === 'run' ? await rehearsal(path, data, ownerFile) : read(path), data);
  console.log(JSON.stringify(result, null, 2));
}
