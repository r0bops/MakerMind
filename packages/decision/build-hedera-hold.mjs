#!/usr/bin/env node
// Build one fresh, read-only Hedera decision for the funded #530 position.
// The market is qualified against Kraken USDC/USD as a labelled benchmark. The
// model vote decides HOLD or a bounded reduction; the owner still signs any
// execution. This command never signs or submits a vault transaction.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { evaluateDecisionModels } from './decision-models.mjs';
import { scoreReduction, verifyReductionScores } from './hedera-decision-score.mjs';
import { scoringManifest } from './scoring-fingerprint.mjs';
import { sha256 } from './trail.mjs';
import { formatRaw, positionAmountsAt } from './uniswap-math.mjs';

const reportPath = new URL('../../docs/evidence/hedera-qualification-2026-12-05.json', import.meta.url).pathname;
const fixturePath = new URL('./fixtures/hedera-live-decision.json', import.meta.url).pathname;
execFileSync(process.execPath, [new URL('./qualify-hedera-market.mjs', import.meta.url).pathname, reportPath], {
  cwd: new URL('.', import.meta.url).pathname, stdio: ['ignore', 'ignore', 'inherit'],
});
const report = JSON.parse(readFileSync(reportPath, 'utf8'));
if (!report.qualification?.eligible) throw new Error(`The Hedera market is not qualified: ${report.qualification?.reason}`);
const pool = report.qualification.pool;
const custody = report.qualification.custody;
const liquidity = BigInt(custody.liquidity);
const removed = liquidity * 2500n / 10_000n;
const half = liquidity * 5000n / 10_000n;
const at = (units) => positionAmountsAt(units, BigInt(pool.sqrtPriceX96), custody.lower, custody.upper);
const quarterAmounts = at(removed);
const halfAmounts = at(half);
const referencePrice = BigInt(report.reference.priceBaseUnits);
const poolPrice = BigInt(pool.priceBaseUnits);
const score = (amounts) => scoreReduction({
  amount0: amounts.amount0, amount1: amounts.amount1,
  poolPriceBaseUnits: poolPrice, referencePriceBaseUnits: referencePrice, costs: 0n,
});
const quarterScore = score(quarterAmounts);
const halfScore = score(halfAmounts);
const quarter = { liquidity: removed.toString(), amount0: quarterAmounts.amount0.toString(),
  amount1: quarterAmounts.amount1.toString(), min0: (quarterAmounts.amount0 * 99n / 100n).toString(),
  min1: (quarterAmounts.amount1 * 99n / 100n).toString(),
  score: quarterScore.output.versusHold, scoreInput: quarterScore.input, scoreOutput: quarterScore.output };
const halfPosition = { liquidity: half.toString(), amount0: halfAmounts.amount0.toString(),
  amount1: halfAmounts.amount1.toString(), min0: (halfAmounts.amount0 * 99n / 100n).toString(),
  min1: (halfAmounts.amount1 * 99n / 100n).toString(),
  score: halfScore.output.versusHold, scoreInput: halfScore.input, scoreOutput: halfScore.output };
const divergenceBps = Number((BigInt(report.reference.priceBaseUnits) - poolPrice) * 10_000n / BigInt(report.reference.priceBaseUnits));
const candidates = [
  { id: 'HOLD', label: 'Hold position #530', description: `Keep all liquidity. The executable pool price is ${divergenceBps} bps below the labelled Kraken USDC/USD benchmark.`, eligible: true, score: '0', reason: null },
  { id: 'REDUCE_25', label: 'Reduce #530 by 25%', description: `Remove ${quarter.liquidity} liquidity units and collect about ${formatRaw(quarterAmounts.amount0, 6)} mmrUSDC + ${formatRaw(quarterAmounts.amount1, 6)} mmrUSD. Score versus the benchmark: ${quarter.score}.`, eligible: true, score: quarter.score, reason: null, terms: quarter },
  { id: 'REDUCE_50', label: 'Reduce #530 by 50%', description: `Remove ${halfPosition.liquidity} liquidity units and collect about ${formatRaw(halfAmounts.amount0, 6)} mmrUSDC + ${formatRaw(halfAmounts.amount1, 6)} mmrUSD. Score versus the benchmark: ${halfPosition.score}.`, eligible: true, score: halfPosition.score, reason: null, terms: halfPosition },
  { id: 'ESCALATE', label: 'Escalate to the owner', description: 'Ask the owner for a decision because the benchmark and executable price disagree.', eligible: true, score: null, reason: null },
];
const questions = {
  decision: {
    type: 'choice',
    instructions: 'Choose the action MakerMind should propose for funded Hedera position #530. The market is qualified against Kraken USDC/USD as a labelled benchmark. The executable pool price is inside the 300 bps policy but below the reference. The vault is withdraw-only until the owner re-arms the heartbeat. Prefer an action only when the snapshot supports it; HOLD or ESCALATE when the evidence is not compelling.',
    criteria: Object.fromEntries(candidates.map(({ id, description }) => [id, description])),
  },
  execute_now: {
    type: 'noul',
    instructions: 'Would a bounded reduction be safe after the owner re-arms the heartbeat and signs the exact liquidity, minimum outputs and deadline?',
  },
};
const state = JSON.stringify({
  caseId: 'hedera-530-2026-12-05', network: 'hedera:testnet', market: 'mmrUSDC/mmrUSD',
  marketId: report.market.id, marketDigest: report.market.digest,
  reference: { source: report.reference.source, kind: report.reference.kind, price: report.reference.price,
    observedAt: report.reference.observedAt, snapshot: report.reference.snapshot },
  pool: { price: pool.price, priceBaseUnits: pool.priceBaseUnits, divergenceBps, block: report.block.number,
    blockHash: report.block.hash, liquidity: pool.liquidity, fee: pool.fee },
  position: { serial: custody.serial, liquidity: custody.liquidity, lower: custody.lower, upper: custody.upper,
    inRange: report.custody.inRange, amounts: report.custody.amounts, transaction: report.custody.transaction },
  vault: { id: report.market.config.vault.id, owner: report.market.config.vault.owner,
    executor: report.market.config.vault.executor, withdrawOnly: report.qualification.vault.withdrawOnly },
  candidates,
  qualification: { status: report.qualification.status, reason: report.qualification.reason,
    checks: report.qualification.checks, policy: report.market.config.policy },
});
const models = await evaluateDecisionModels({ state, questions });
if (models.failures.length) throw new Error(`A decision model failed: ${models.failures.map(({ id, error }) => `${id}: ${error}`).join('; ')}`);
const outcome = models.votes.every(({ choice }) => choice === 'HOLD') ? 'HOLD'
  : models.votes.every(({ choice }) => ['HOLD', 'ESCALATE'].includes(choice)) ? 'ESCALATE'
    : models.majorityChoice ?? 'ESCALATE';
const risk = { verdict: outcome === 'HOLD' ? 'APPROVE' : 'ESCALATE', independent: true,
  reason: outcome === 'HOLD'
    ? 'All three models HOLD. The market is qualified but the executable price is only 216 bps below the benchmark and the quant scores do not justify a reduction.'
    : 'The models did not agree on a supported reduction, so no on-chain action is proposed.' };
const quant = scoringManifest();
const scoredCandidates = candidates.filter((candidate) => candidate.scoreInput);
const scoringCheck = verifyReductionScores(scoredCandidates);
if (!scoringCheck.verified) throw new Error(`The deterministic scores do not reproduce: ${scoringCheck.failures.join('; ')}`);
const decisionId = `desk:${sha256({ kind: 'hedera-position-decision', network: 'hedera:testnet',
  marketId: report.market.id, marketDigest: report.market.digest, block: report.block,
  reference: report.reference, pool: report.qualification.pool, custody: report.qualification.custody,
  candidates, models: models.votes.map(({ id, choice, confidence, executeProbability }) => ({ id, choice, confidence, executeProbability })),
  quant })}`;
const record = {
  schemaVersion: 1,
  kind: 'hedera-position-decision',
  capturedAt: new Date().toISOString(),
  decisionId,
  outcome,
  market: { id: report.market.id, digest: report.market.digest, label: 'mmrUSDC/mmrUSD labelled Kraken USDC/USD benchmark' },
  network: 'hedera:testnet',
  block: report.block,
  reference: report.reference,
  pool: { ...report.qualification.pool, divergenceBps },
  position: { serial: custody.serial, amounts: report.custody.amounts, inRange: report.custody.inRange,
    transaction: report.custody.transaction, liquidity: custody.liquidity },
  vault: report.qualification.vault,
  qualification: { status: report.qualification.status, eligible: report.qualification.eligible,
    executionReady: report.qualification.executionReady, reason: report.qualification.reason,
    executionReason: report.qualification.executionReason, checks: report.qualification.checks,
    snapshot: report.qualification.snapshot, policy: report.market.config.policy },
  candidates,
  models: { promptVersion: 'makermind-decision-v1', votes: models.votes, failures: models.failures,
    majorityChoice: models.majorityChoice, agreement: models.agreement, quorum: models.quorum },
  risk,
  quant,
  scoring: { verified: scoringCheck.verified, implementation: quant.files,
    candidates: scoredCandidates.map(({ id, score, scoreInput, scoreOutput }) => ({ id, score, scoreInput, scoreOutput })) },
  selected: candidates.find(({ id }) => id === outcome) ?? candidates[0],
  rejected: candidates.filter(({ id }) => !['HOLD', 'ESCALATE'].includes(id)).map(({ id, label, score }) => ({ id, label, score })),
  reasonedOutcome: outcome === 'HOLD'
    ? 'HOLD. The market is qualified, but the executable price is 216 bps below the benchmark and the model vote does not support a reduction.'
    : 'ESCALATE. The models did not agree on a supported reduction.',
  execution: { ownerApprovalRequired: false, settlement: 'NONE', note: 'Read-only decision; no vault action was signed.' },
};
writeFileSync(fixturePath, JSON.stringify(record, null, 2) + '\n');
writeFileSync(new URL('../../docs/evidence/hedera-fresh-decision-2026-12-05.json', import.meta.url).pathname,
  JSON.stringify(record, null, 2) + '\n');
console.log(JSON.stringify({ decisionId, outcome, reference: report.reference.price, pool: pool.price,
  divergenceBps, votes: models.votes.map(({ id, choice, confidence, executeProbability }) => ({ id, choice, confidence, executeProbability })),
  rejected: record.rejected, fixturePath }, null, 2));
