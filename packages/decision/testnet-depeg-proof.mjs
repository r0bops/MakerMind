import { readFileSync } from 'node:fs';
import { Interface, toQuantity } from 'ethers';
import { checkCoordinatedAction, readCoordination } from './coordination.mjs';
import { depegFixture, replayDepeg } from './depeg-replay.mjs';
import { verifyTestnetMarket } from './testnet-market-replay.mjs';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const RPC = 'https://testnet.hashio.io/api';
const vaultAbi = new Interface([
  'function approveReduction(uint256 nonce,(uint256 serial,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline) terms)',
  'function executeReduction(uint256 nonce,(uint256 serial,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline) terms)',
  'event PositionReduced(uint256 indexed serial,uint256 indexed nonce,uint128 removedLiquidity,(uint128 remainingLiquidity,uint256 amount0Decreased,uint256 amount1Decreased,uint256 amount0Collected,uint256 amount1Collected) result)',
]);
const poolAbi = new Interface(['function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)']);
const positionAbi = new Interface([
  'function positions(uint256) view returns (address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)',
]);
const tokenAbi = new Interface(['function balanceOf(address) view returns (uint256)']);
const assert = (valid, message) => { if (!valid) throw new Error(message); };
const address = (id) => '0x' + BigInt(id.split('.')[2]).toString(16).padStart(40, '0');
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const nativeId = (id) => id.replace('@', '-').replace(/\.(\d{9})$/, '-$1');

async function request(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error('Could not read evidence from ' + url);
  return response.json();
}
const record = (id) => request(MIRROR + '/contracts/results/' + nativeId(id));
async function call(to, iface, method, args, block) {
  const data = iface.encodeFunctionData(method, args);
  const response = await request(RPC, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, toQuantity(block)] }) });
  if (response.error) throw new Error(response.error.message);
  return iface.decodeFunctionResult(method, response.result);
}

async function verify(deskPath, marketPath) {
  const desk = read(deskPath);
  const market = read(marketPath);
  const { points, policy } = depegFixture();
  const model = replayDepeg(points, policy);
  const trace = await verifyTestnetMarket(marketPath, { id: 'kraken-usdc-usd-depeg-desk-v1', mode: 'replayed-market', points });
  const { position, vault, owner, executor } = desk;
  assert(desk.exits.length === model.actions.length, 'The desk did not capture both warnings');
  const starting = await call(address(position.manager), positionAbi, 'positions', [position.serial], position.mintedBlock);
  assert(BigInt(position.liquidity) === starting[5] && Number(starting[3]) === position.tickLower &&
    Number(starting[4]) === position.tickUpper && starting[0].toLowerCase() === address(market.base) &&
    starting[1].toLowerCase() === address(market.quote), 'Starting position differs from the pinned Hedera block');
  const accounts = await Promise.all([owner, executor].map((id) => request(MIRROR + '/accounts/' + id)));
  const signerAddresses = accounts.map(({ account, evm_address: evmAddress }) => [address(account), evmAddress.toLowerCase()]);
  const balances = async (block) => Promise.all([market.base, market.quote].map(async (id) => {
    const [balance] = await call(address(id), tokenAbi, 'balanceOf', [address(vault)], block);
    return balance;
  }));
  let remaining = starting[5];
  const inventory = await balances(position.mintedBlock);
  const settled = [];
  const rangeBreak = market.prices.find((point) => point.tradeId === model.firstBelowRange.tradeId);
  for (const [i, step] of desk.exits.entries()) {
    const warning = model.actions[i];
    const observation = market.prices.find((point) => point.tradeId === warning.tradeId);
    const currentBlock = BigInt(observation.observationBlock);
    const next = market.prices[market.prices.indexOf(observation) + 1];
    const [approval, execution, slot] = await Promise.all([record(step.owner.txId), record(step.execution.txId),
      call(market.pool, poolAbi, 'slot0', [], currentBlock)]);
    const { plan } = step;
    const tick = Number(slot[1]);
    const target = starting[5] - starting[5] * warning.totalReductionBps / 10000n;
    assert(tick === step.tick && tick >= position.tickLower && tick < position.tickUpper &&
      BigInt(execution.block_number) >= currentBlock && BigInt(execution.block_number) < BigInt(next.observationBlock) &&
      BigInt(execution.block_number) < BigInt(rangeBreak.observationBlock) && plan.vault === vault && plan.terms.serial === position.serial,
    'Withdrawal did not settle between the in-range warning and the next market checkpoint');
    assert(signerAddresses[0].includes(approval.from.toLowerCase()) && signerAddresses[1].includes(execution.from.toLowerCase()) &&
      [approval, execution].every(({ to, result }) => to.toLowerCase() === address(vault) && result === 'SUCCESS') &&
      approval.timestamp < execution.timestamp &&
      approval.function_parameters === vaultAbi.encodeFunctionData('approveReduction', [plan.nonce, plan.terms]) &&
      execution.function_parameters === vaultAbi.encodeFunctionData('executeReduction', [plan.nonce, plan.terms]),
    'Testnet approval or execution differs from the exact plan');
    const { proposal, verdict } = await readCoordination(plan, execution.timestamp);
    checkCoordinatedAction(plan, proposal, verdict, Number(execution.timestamp.split('.')[0]));
    assert(proposal.sequence === step.analyst.sequence && verdict.sequence === step.risk.sequence, 'Coordination sequences differ');
    const event = execution.logs.flatMap((log) => {
      if (log.address.toLowerCase() !== address(vault)) return [];
      const parsed = vaultAbi.parseLog(log);
      return parsed?.name === 'PositionReduced' ? [parsed.args] : [];
    });
    assert(event.length === 1 && event[0].removedLiquidity === remaining - target && event[0].result.remainingLiquidity === target &&
      execution.hash === step.result.hash && approval.hash === step.result.approvalHash &&
      event[0].result.amount0Collected.toString() === step.result.collected[0] &&
      event[0].result.amount1Collected.toString() === step.result.collected[1], 'Vault settlement differs from the recorded exit');
    const [paid, positionAfter] = await Promise.all([balances(execution.block_number),
      call(address(position.manager), positionAbi, 'positions', [position.serial], execution.block_number)]);
    inventory[0] += event[0].result.amount0Collected;
    inventory[1] += event[0].result.amount1Collected;
    assert(paid.every((balance, index) => balance === inventory[index]) && positionAfter[5] === target,
      'Vault inventory or remaining liquidity differs from the receipt');
    remaining = target;
    settled.push({ tradeId: warning.tradeId, tick, liquidity: remaining.toString(), transaction: execution.hash });
  }
  return { market: trace, rangeBreak: rangeBreak.tradeId, exits: settled, finalInventory: inventory.map(String) };
}

try {
  const [, , desk, market] = process.argv;
  assert(desk && market, 'Use testnet-depeg-proof.mjs <desk-evidence.json> <market-evidence.json>');
  console.log(JSON.stringify(await verify(desk, market), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
