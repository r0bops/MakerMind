#!/usr/bin/env node
// Produce one fresh read-only decision record from the live reference, the
// executable quote, the Hedera position read and the three OpenCode Go models.
// Nothing is signed and no vault action is submitted.
import { writeFileSync } from 'node:fs';
import { buildLiveDecision, evaluateDecisionModels } from './decision-models.mjs';
import { readDemoPositionCached } from './hedera-demo-position.mjs';
import { readRobinhoodQuote } from './robinhood-quote.mjs';
import { mergeRiskReview, reviewLiveDecision } from './risk-officer-review.mjs';
import { buildRwaCheck, readRobinhoodReference } from './rwa-reference.mjs';

const size = process.argv[2] ?? '0.001';
const out = process.argv.find((arg) => arg.startsWith('--out='))?.slice('--out='.length)
  ?? new URL(`../../docs/evidence/live-decision-${new Date().toISOString().slice(0, 10)}.json`, import.meta.url).pathname;
const [reference, quote, hedera] = await Promise.all([
  readRobinhoodReference(),
  readRobinhoodQuote({ size }),
  readDemoPositionCached(),
]);
const rwa = buildRwaCheck({ reference, quote });
const base = buildLiveDecision({ reference, quote, rwa, hedera });
const models = await evaluateDecisionModels({ state: base.state, questions: base.questions });
const provisional = buildLiveDecision({ reference, quote, rwa, hedera, models });
const riskReview = await reviewLiveDecision({ record: provisional.record });
const risk = mergeRiskReview(provisional.risk, riskReview, provisional.record.selected);
const decision = buildLiveDecision({ reference, quote, rwa, hedera, models, risk }).record;
const output = {
  generatedAt: new Date().toISOString(),
  mode: 'fresh-read-only',
  note: 'No wallet, approval or settlement. The decision is a read-only record; owner approval remains a separate action.',
  rwa: { status: rwa.status, reason: rwa.reason, summary: rwa.summary, divergenceBps: rwa.divergenceBps },
  decision,
  riskReview,
  hedera,
};
writeFileSync(out, JSON.stringify(output, null, 2) + '\n');
console.log(JSON.stringify({ out, decisionId: decision.decisionId, outcome: decision.outcome,
  reason: decision.reasonedOutcome, gate: decision.gate?.reason,
  models: decision.models.votes.map(({ id, choice, confidence, executeProbability }) => ({ id, choice, confidence, executeProbability })),
  riskOfficer: { status: riskReview.status, reason: riskReview.reason, model: riskReview.model?.model },
  failures: decision.models.failures, hedera: hedera.positions }, null, 2));
if (decision.models.failures.length) process.exitCode = 1;
