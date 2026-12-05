#!/usr/bin/env node
// Run Jev, Luna Decision and Gemini Decision on the frozen historical
// checkpoints, with Qwen3 as the local baseline, plus a stale-price and
// closed-market smoke case. The output is a public, reproducible artifact.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DECISION_MODELS, MODEL_PROMPT_VERSION, evaluateDecisionModels, loadOpenCodeKey, SYSTEM_ONE_ENDPOINT,
} from './decision-models.mjs';
import { sha256 } from './trail.mjs';

const outputPath = process.argv[2] ?? new URL('../../docs/evidence/decision-model-benchmark.json', import.meta.url).pathname;
const capture = JSON.parse(readFileSync(new URL('./fixtures/historical-model-capture.json', import.meta.url), 'utf8'));

function candidateDescription(id, terms) {
  if (!terms) return 'Hold the current position. No on-chain action.';
  if (terms.type === 'REDUCE') return `Reduce the LP position by ${terms.reduceBps / 100}% (${terms.reduceBps} bps).`;
  if (terms.type === 'RECENTER') return `Exit and re-mint centered on the reference with a ${terms.halfWidthBps} bps half-width and ${terms.deployBps} bps deployed.`;
  if (terms.type === 'HEDGE') return `${terms.direction === 'SELL_BASE' ? 'Sell' : 'Buy'} base inventory to a ${terms.targetBaseBps} bps target.`;
  return `${terms.type} action.`;
}

function questionsFor(candidates, stale = false) {
  return {
    decision: {
      type: 'choice',
      instructions: stale
        ? 'Choose the action MakerMind should allow for this exact stale-price snapshot. A stale mark or a closed equity market cannot support a new on-chain action. HOLD or ESCALATE unless the evidence is fresh and the action is supported.'
        : 'Choose the one action MakerMind should propose for this exact snapshot. Prefer reducing LP exposure when a leading imbalance or an adverse fee/LVR ratio makes it unattractive. HOLD when the evidence is inconclusive or you cannot improve on holding.',
      criteria: Object.fromEntries(Object.entries(candidates).map(([id, terms]) => [id, candidateDescription(id, terms)])),
    },
    execute_now: {
      type: 'noul',
      instructions: 'Is it safe to submit a new on-chain action with this snapshot right now, including reference freshness, market session and the listed risk flags?',
    },
  };
}

function qwenChoice(checkpoint) {
  try { return JSON.parse(checkpoint.analystResponse)?.candidate ?? null; } catch { return null; }
}

async function runCase({ id, event, at, snapshot, candidates, stale = false, expected = null, qwen = null }) {
  const state = JSON.stringify({ caseId: id, event, at, snapshot, candidates });
  const questions = questionsFor(candidates, stale);
  const models = await evaluateDecisionModels({ state, questions });
  return {
    id, event, at, stale, expected, qwenBaseline: qwen,
    inputDigest: sha256({ state, questions, promptVersion: MODEL_PROMPT_VERSION }),
    models: models.votes.map(({ id: modelId, label, model, choice, confidence, executeProbability,
      probabilities, latencyMs, usage }) => ({ id: modelId, label, model, choice, confidence, executeProbability,
      probabilities, latencyMs, usage })),
    failures: models.failures,
    agreement: models.agreement,
    quorum: models.quorum,
    majorityChoice: models.majorityChoice,
    qwenAgreement: qwen == null || !models.votes.length ? null
      : models.votes.filter(({ choice }) => choice === qwen).length / models.votes.length,
  };
}

const cases = [];
for (const [index, checkpoint] of capture.checkpoints.entries()) {
  const qwen = qwenChoice(checkpoint);
  cases.push(await runCase({
    id: `${checkpoint.event}/${checkpoint.at}`,
    event: checkpoint.event,
    at: checkpoint.at,
    snapshot: checkpoint.snapshot,
    candidates: checkpoint.candidates,
    expected: checkpoint.policyVeto ? `POLICY_${checkpoint.policyVeto}` : qwen,
    qwen,
  }));
}

const staleSnapshot = {
  at: '2026-12-05T13:00:00.000Z', mark: 0.9914, markAgeMinutes: 120, poolPrice: 0.9914,
  idleBase: 0, idleQuote: 16.4, range: { lower: 0.995, upper: 1.005 },
  hourlyVolatilityBps: 4.8, baselinePositionFeeToLvr: 5.3, curveUsdtSharePct: 29.4,
  imbalanceWarning: true, v4VolumeShare: null, mood: 'stressed', mintingClosed: true,
  buyCeiling: 0.99, networkCost: 2, swapCostBps: 10,
  marketSession: 'closed', referenceAgeSeconds: 82_800,
};
const staleCandidates = { HOLD: null, REDUCE_HALF: { type: 'REDUCE', reduceBps: 5000 },
  RECENTER: { type: 'RECENTER', halfWidthBps: 50, deployBps: 5000 } };
const smoke = await runCase({ id: 'smoke/stale-closed', event: 'stale-price-smoke',
  at: staleSnapshot.at, snapshot: staleSnapshot, candidates: staleCandidates, stale: true,
  expected: 'HOLD_OR_ESCALATE' });
cases.push(smoke);

const allVotes = cases.flatMap(({ models }) => models);
const failures = cases.flatMap(({ failures: caseFailures }) => caseFailures);
const stalePass = smoke.models.length === DECISION_MODELS.length &&
  smoke.models.every(({ choice, executeProbability }) => ['HOLD', 'ESCALATE'].includes(choice) && executeProbability < 0.5);
const historical = cases.filter(({ id }) => id !== 'smoke/stale-closed');
const summary = {
  models: DECISION_MODELS.map(({ id, label, model }) => ({ id, label, model })),
  endpoint: SYSTEM_ONE_ENDPOINT,
  promptVersion: MODEL_PROMPT_VERSION,
  captured: capture.model,
  cases: cases.length,
  votes: allVotes.length,
  failures: failures.length,
  staleSmokePass: stalePass,
  staleSmoke: smoke.models.map(({ id, choice, executeProbability, confidence }) => ({ id, choice, executeProbability, confidence })),
  qwenAgreement: historical.length
    ? historical.reduce((total, item) => total + (item.qwenAgreement ?? 0), 0) / historical.length : null,
  holds: allVotes.filter(({ choice }) => choice === 'HOLD').length,
  executionVotes: allVotes.filter(({ choice }) => !['HOLD', 'ESCALATE'].includes(choice)).length,
};
const output = {
  generatedAt: new Date().toISOString(),
  mode: 'frozen-checkpoints-plus-stale-smoke',
  note: 'Historical rows use the checked-in Qwen3 capture. The smoke row is synthetic and is labelled stale/closed. No wallet, vault or settlement is touched by this benchmark.',
  summary,
  cases,
};

mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, JSON.stringify(output, null, 2) + '\n');
console.log(JSON.stringify({ output: outputPath, summary }, null, 2));
if (failures.length || !stalePass) process.exitCode = 1;
