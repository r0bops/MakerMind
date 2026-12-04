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

async function vaultBalances(vault) {
  const { tokens } = await mirror(`accounts/${vault}/tokens?limit=100`);
  return [FIXTURE.base, FIXTURE.quote].map((id) => {
    const balance = tokens.find(({ token_id }) => token_id === id)?.balance;
    assert(Number.isSafeInteger(balance) && balance >= 0, `Missing or invalid vault token balance for ${id}`);
    return BigInt(balance);
  });
}

async function settledHtsTransfers(txId, timestamp) {
  const id = txId.replace('@', '-').replace(/\.(\d{9})$/, '-$1');
  const { transactions } = await mirror(`transactions/${id}`);
  const family = transactions.filter((record) => record.result === 'SUCCESS' &&
    (record.nonce === 0 ? record.consensus_timestamp === timestamp : record.parent_consensus_timestamp === timestamp))
    .sort((left, right) => left.nonce - right.nonce);
  assert(family.some(({ nonce }) => nonce === 0) && new Set(family.map(({ nonce }) => nonce)).size === family.length,
    'Missing or duplicate Hedera transfer records');
  return { tokens: family.flatMap(({ token_transfers }) => token_transfers ?? []),
    nfts: family.flatMap(({ nft_transfers }) => nft_transfers ?? []) };
}

function tokenMovement(transfers, account, token) {
  let received = 0n;
  let sent = 0n;
  for (const { token_id, account: participant, amount } of transfers) {
    if (token_id !== token || participant !== account) continue;
    assert(Number.isSafeInteger(amount), 'Invalid Hedera token transfer amount');
    if (amount > 0) received += BigInt(amount);
    else sent -= BigInt(amount);
  }
  return { received, sent };
}

async function verifyRecovery(report, serial, ownerAddresses, vaultAddresses) {
  const { revoke, inventory, position } = report.recovery;
  const [revoked, withdrawn, returned] = await Promise.all([revoke, inventory, position].map(indexed));
  assert([revoked, withdrawn, returned].every((receipt) => receipt.result === 'SUCCESS' &&
    ownerAddresses.includes(receipt.from.toLowerCase()) && vaultAddresses.includes(receipt.to.toLowerCase())) &&
    revoked.timestamp < withdrawn.timestamp && withdrawn.timestamp < returned.timestamp &&
    revoked.function_parameters === vaultAbi.encodeFunctionData('setExecutor', [ZeroAddress]) &&
    returned.function_parameters === vaultAbi.encodeFunctionData('withdrawPosition', [serial]),
  'Owner recovery receipts do not match the sequence or position');
  const expected = vaultAbi.decodeFunctionData('withdrawInventory', withdrawn.function_parameters);
  const [idle, nft] = await Promise.all([settledHtsTransfers(inventory, withdrawn.timestamp), settledHtsTransfers(position, returned.timestamp)]);
  const assets = [FIXTURE.base, FIXTURE.quote].map((id, i) => {
    const owner = tokenMovement(idle.tokens, report.owner, id);
    const vault = tokenMovement(idle.tokens, report.vault, id);
    assert(owner.received === expected[i] && vault.sent === expected[i], 'Recovered token amount does not match owner receipt');
    return owner.received.toString();
  });
  assert(nft.nfts.some(({ token_id, serial_number, sender_account_id, receiver_account_id }) => token_id === COLLECTION_ID &&
    String(serial_number) === serial && sender_account_id === report.vault && receiver_account_id === report.owner),
  'Final position was not returned to the owner');
  return { owner: report.owner, assets, serial };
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

async function rangeCheckpoint(minimumBlock = 0) {
  return until(async () => {
    const block = await rpc('eth_getBlockByNumber', ['latest', false]);
    return BigInt(block.number) >= BigInt(minimumBlock) ? block : null;
  }, `range consensus block ${minimumBlock}`);
}

async function armIfStale(prefix, owner, vault, minimumBlock) {
  const address = hexAddress(vault);
  const checkpoint = await rangeCheckpoint(minimumBlock);
  const [[withdrawOnly], [epoch]] = await Promise.all([
    call(address, vaultAbi, 'withdrawOnly', [], {}, checkpoint.number),
    call(address, vaultAbi, 'heartbeatEpoch', [], {}, checkpoint.number),
  ]);
  if (!withdrawOnly) return checkpoint;
  const armed = await action(prefix, `arm-epoch-${epoch}`, owner, vault, 'startHeartbeat', [600], 2_200_000);
  return rangeCheckpoint((await indexed(armed.txId)).block_number);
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

async function completeRangeStep(prefix, scenario, market, serial, spacing, vault, owner, executor, minimumBlock) {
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
      return { ...plan, approval: savedApproval.txId, execution: savedExecution.txId, executionBlock: receipt.block_number,
        newSerial: changed.newSerial.toString() };
    }
    if (plan?.decision.action === 'HOLD') return plan;

    let earliest = minimumBlock;
    if (savedApproval) {
      const receipt = await indexed(savedApproval.txId);
      if (receipt.result !== 'SUCCESS') continue;
      earliest = Math.max(earliest, receipt.block_number);
    }
    let start;
    if (['WIDEN', 'NARROW', 'RECENTER'].includes(scenario.expected)) {
      await assertFundedExecutor(executor);
      start = await armIfStale(prefix, owner, vault, earliest);
    } else {
      start = await rangeCheckpoint(earliest);
    }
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
    const receipt = await indexed(executed.txId);
    const changed = vaultEvent(receipt, 'RangeChanged');
    return { ...plan, approval: approved.txId, execution: executed.txId, executionBlock: receipt.block_number,
      newSerial: changed.newSerial.toString() };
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
    const opening = await seed(prefix, vault, owner, executor);
    const [spacing] = await call(FIXTURE.pool, poolAbi, 'tickSpacing');
    let serial = opening.serial;
    let minimumBlock = opening.block;
    const steps = [];
    for (const scenario of SCENARIOS) {
      const step = await completeRangeStep(prefix, scenario, market, serial, spacing, vault, owner, executor, minimumBlock);
      steps.push(step);
      serial = step.newSerial ?? serial;
      minimumBlock = step.executionBlock ?? minimumBlock;
    }
    const result = { network: 'hedera:testnet', owner: ownerInfo.account, executor: executorInfo.account, ...deployment, opening, steps };
    await verify(result, marketFolder);
    const revoke = await action(prefix, 'revoke', owner, vault, 'setExecutor', [ZeroAddress]);
    const [balance0, balance1] = await vaultBalances(vault);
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
    const [oldRange, newRange, transfers] = await Promise.all([
      readPosition(serial, at), readPosition(step.newSerial, at), settledHtsTransfers(step.execution, execution.timestamp),
    ]);
    const [base, quote] = [FIXTURE.base, FIXTURE.quote].map((id) => tokenMovement(transfers.tokens, report.vault, id));
    const custody = transfers.nfts.filter(({ token_id, serial_number }) =>
      token_id === COLLECTION_ID && String(serial_number) === step.newSerial).at(-1);
    assert(changed.oldSerial.toString() === serial && changed.newSerial.toString() === step.newSerial &&
      oldRange.liquidity === '0' && changed.newLiquidity.toString() === newRange.liquidity &&
      newRange.lower === step.decision.target.lower && newRange.upper === step.decision.target.upper && custody?.receiver_account_id === report.vault &&
      base.received === changed.collected0 && quote.received === changed.collected1 &&
      base.sent === changed.deposited0 && quote.sent === changed.deposited1,
    'Range liquidity, custody or balances differ from settlement');
    serial = step.newSerial;
  }
  const recovery = report.recovery ? await verifyRecovery(report, serial, actors[0], vaultAddresses) : undefined;
  return { vault: report.vault, actions: report.steps.map((step) => [step.decision.action, step.decision.reason ?? step.execution]),
    finalSerial: serial, recovery };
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
