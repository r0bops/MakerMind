import { Interface } from 'ethers';
import desk from './fixtures/hedera-depeg-desk-run.json' with { type: 'json' };
import market from './fixtures/hedera-depeg-market-run.json' with { type: 'json' };
import { checkCoordinatedAction, readAgentMessage, verifyConnection } from './coordination.mjs';
import { depegFixture, replayDepeg } from './depeg-replay.mjs';
import { readDemoPositionCached } from './hedera-demo-position.mjs';
import { formatPrice, priceForSqrt } from './pool-price.mjs';
import { validatePriceMark } from './price-mark.mjs';
import { formatRaw } from './uniswap-math.mjs';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const HASH = /^0x[\da-f]{64}$/i;
const ROUTER = '0.0.1414040';
const address = (id) => `0x${BigInt(id.split('.')[2]).toString(16).padStart(40, '0')}`;
const nativeId = (id) => id.replace('@', '-').replace(/\.(\d{9})$/, '-$1');
const txLink = (hash) => `https://hashscan.io/testnet/transaction/${hash}`;
const isoTime = (timestamp) => new Date(Number(timestamp) * 1000).toISOString();
const must = (condition, message) => { if (!condition) throw new Error(message); };
const swapAbi = new Interface([
  'event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)',
]);
const vaultAbi = new Interface([
  'function approveReduction(uint256 nonce,(uint256 serial,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline) terms)',
  'function executeReduction(uint256 nonce,(uint256 serial,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline) terms)',
  'event PositionReduced(uint256 indexed serial,uint256 indexed nonce,uint128 removedLiquidity,(uint128 remainingLiquidity,uint256 amount0Decreased,uint256 amount1Decreased,uint256 amount0Collected,uint256 amount1Collected) result)',
]);

async function mirror(path) {
  const response = await fetch(`${MIRROR}/${path}`, { cache: 'no-store', signal: AbortSignal.timeout(8_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Hedera Mirror Node is temporarily unavailable.');
  return response.json();
}

const contractResult = (query, id) => query(`contracts/results/${nativeId(id)}`);
const txFrom = (receipt, account, alias) => [address(account), alias?.toLowerCase()].includes(receipt.from?.toLowerCase());
const contractIs = (receipt, id) => receipt.contract_id === id || receipt.to?.toLowerCase() === address(id);
const eventArgs = (iface, receipt, contract, event) => (receipt.logs ?? [])
  .filter((log) => log.address.toLowerCase() === contract.toLowerCase() && log.topics[0] === iface.getEvent(event).topicHash)
  .map((log) => iface.parseLog(log).args);
const tokens = ['mmrUSDC', 'mmrUSD'];

export function localSwap(receipt) {
  must(receipt && receipt.result === 'SUCCESS' && HASH.test(receipt.hash), 'No successful Hedera testnet receipt was found.');
  must(contractIs(receipt, ROUTER), 'This transaction did not call the expected SaucerSwap router.');
  const swaps = eventArgs(swapAbi, receipt, market.pool, 'Swap');
  must(swaps.length === 1, 'This receipt must contain one swap in the demo pool.');
  const swap = swaps[0];
  const firstIn = swap.amount0 > 0n && swap.amount1 < 0n;
  must(firstIn || (swap.amount0 < 0n && swap.amount1 > 0n), 'The swap did not exchange both demo assets.');
  const input = firstIn ? 0 : 1;
  const amounts = [swap.amount0, swap.amount1];
  return {
    hash: receipt.hash, url: txLink(receipt.hash), sender: receipt.from, block: receipt.block_number, at: isoTime(receipt.timestamp),
    pool: market.poolId, price: formatPrice(priceForSqrt(swap.sqrtPriceX96, market.baseIsToken0)), tick: Number(swap.tick),
    input: { token: tokens[input], amount: formatRaw(amounts[input], 6) },
    output: { token: tokens[1 - input], amount: formatRaw(-amounts[1 - input], 6) },
  };
}

export async function readDemoSwap(hash, { query = mirror } = {}) {
  must(HASH.test(hash), 'Paste a Hedera transaction hash.');
  const receipt = await contractResult(query, hash);
  must(receipt?.hash?.toLowerCase() === hash.toLowerCase(), 'This transaction is not indexed on Hedera testnet yet.');
  const trade = localSwap(receipt);
  const recorded = market.prices.some((point) => point.txId && BigInt(point.observationBlock) === BigInt(trade.block)
    && txFrom(receipt, market.operator, market.wallet));
  const policy = { source: 'saucerswap-v2-testnet', decimals: 8, maxAgeSeconds: 120, maxDivergenceBps: 100 };
  const mark = {
    source: policy.source, decimals: policy.decimals, snapshot: trade.hash, observedAt: Math.floor(Number(receipt.timestamp)),
    priceBaseUnits: trade.price.replace('.', ''),
  };
  const gate = validatePriceMark({ mark, decisionAt: Math.floor(Date.now() / 1000), policy });
  const currentVault = await readDemoPositionCached();
  return {
    trade, currentVault, mode: recorded ? 'recorded' : 'testnet', verdict: 'HOLD', gate,
    reason: gate.reason === 'MARK_AGE'
      ? 'The observed price is outside the two-minute window for a new decision.'
      : 'The demo pool uses mock assets. A fresh independent reference price is required for an actionable quote.',
  };
}

export async function verifyDemoRehearsal({ query = mirror } = {}) {
  const [step] = desk.exits;
  const { plan } = step;
  const { topic } = plan.coordination;
  const [swapReceipt, approval, execution, owner, executor, proposalRecord, verdictRecord] = await Promise.all([
    contractResult(query, step.observation.txId), contractResult(query, step.owner.txId),
    contractResult(query, step.execution.txId), query(`accounts/${desk.owner}`), query(`accounts/${desk.executor}`),
    query(`topics/${topic}/messages/${step.analyst.sequence}`), query(`topics/${topic}/messages/${step.risk.sequence}`),
    verifyConnection(plan.coordination, query),
  ]);
  const trade = localSwap(swapReceipt);
  must(txFrom(swapReceipt, market.operator, market.wallet) && market.operator !== desk.owner
    && BigInt(trade.block) === BigInt(step.observation.observationBlock) && trade.price === step.observation.observed,
  'The recorded trader and pool observation did not match.');

  const proposal = { ...readAgentMessage(proposalRecord, plan.coordination), sequence: proposalRecord.sequence_number };
  const verdict = { ...readAgentMessage(verdictRecord, plan.coordination), sequence: verdictRecord.sequence_number };
  checkCoordinatedAction(plan, proposal, verdict, Math.floor(Number(execution?.timestamp)));
  must(approval?.result === 'SUCCESS' && execution?.result === 'SUCCESS'
    && contractIs(approval, desk.vault) && contractIs(execution, desk.vault)
    && txFrom(approval, desk.owner, owner.evm_address) && txFrom(execution, desk.executor, executor.evm_address)
    && swapReceipt.timestamp < proposalRecord.consensus_timestamp
    && swapReceipt.timestamp < approval.timestamp
    && proposalRecord.consensus_timestamp < verdictRecord.consensus_timestamp
    && approval.timestamp < execution.timestamp && verdictRecord.consensus_timestamp < execution.timestamp,
  'The trader, owner approval, or restricted execution did not match.');
  must(approval.hash === step.result.approvalHash && execution.hash === step.result.hash
    && approval.function_parameters === vaultAbi.encodeFunctionData('approveReduction', [plan.nonce, plan.terms])
    && execution.function_parameters === vaultAbi.encodeFunctionData('executeReduction', [plan.nonce, plan.terms]),
  'The Hedera approval and settlement did not use the exact reduction terms.');

  const [reduction] = eventArgs(vaultAbi, execution, address(desk.vault), 'PositionReduced');
  must(reduction && reduction.serial === BigInt(plan.terms.serial) && reduction.nonce === BigInt(plan.nonce)
    && reduction.removedLiquidity === BigInt(plan.terms.liquidity)
    && reduction.result.remainingLiquidity === BigInt(step.result.remaining),
  'The confirmed result did not reduce the expected liquidity.');
  const { points, policy } = depegFixture();
  const scenario = replayDepeg(points, policy);
  const [decision] = scenario.actions;
  must(decision.tradeId === step.observation.tradeId
    && (BigInt(step.before) * decision.totalReductionBps / 10_000n) === reduction.removedLiquidity,
  'The scenario rule did not reproduce the recorded action.');
  const topicLink = (sequence) => `${MIRROR}/topics/${topic}/messages/${sequence}`;
  return {
    mode: 'rehearsal', network: 'Hedera testnet', trade, trader: market.operator,
    proposal: { reduced: formatRaw(decision.totalReductionBps, 2), serial: desk.position.serial, url: topicLink(proposal.sequence) },
    risk: { verdict: verdict.status, url: topicLink(verdict.sequence) },
    approval: { owner: desk.owner, url: txLink(approval.hash) },
    settlement: { executor: desk.executor, vault: desk.vault, url: txLink(execution.hash),
      block: execution.block_number, remaining: reduction.result.remainingLiquidity.toString(),
      collected: [reduction.result.amount0Collected, reduction.result.amount1Collected].map((value, index) => ({
        token: tokens[index], amount: formatRaw(value, 6),
      })),
    },
  };
}
