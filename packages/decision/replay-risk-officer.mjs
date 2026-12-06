#!/usr/bin/env node
// Reproduce the labelled Risk Officer veto for issue #71.
//
//   node replay-risk-officer.mjs                 # offline replay of the recorded answer
//   node replay-risk-officer.mjs --live          # fresh Gemini call (needs OPENCODE_API_KEY)
//
// The historical model veto preceded the funded-score guard. Offline verification
// compares that recorded model response with the policy used by today's worker.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { prepareDeskDecision, reviewedDeskVerdict } from './desk-preparation.mjs';
import { reviewDeskProposal } from './risk-officer-review.mjs';
import { decisionAt, scoredFixture, snapshotFixture } from './test/support/snapshot-evidence.mjs';

const args = process.argv.slice(2);
const live = args.includes('--live');
const recordedPath = args.find((arg) => arg.startsWith('--recorded='))?.slice('--recorded='.length)
  ?? new URL('../../docs/evidence/risk-officer-veto-2026-12-05.json', import.meta.url).pathname;
const out = args.find((arg) => arg.startsWith('--out='))?.slice('--out='.length);

function syntheticDecision() {
  const { market, owner, vault, terms, coordination } = snapshotFixture;
  const config = { ...market, reference: { source: 'test:exact-pair', kind: 'provider-feed', mapping: 'Synthetic fixture pair' } };
  const { snapshot, candidate } = scoredFixture(config, {
    priceBaseUnits: '100480000', snapshot: 'synthetic:near-limit:USDC/USD',
  });
  if (snapshot.status !== 'READY') throw new Error(`The synthetic near-limit snapshot is ${snapshot.reason}`);
  const prepared = prepareDeskDecision({
    owner, vault, network: 'hedera:testnet', asset: 'saucerswap', action: 'reduction', terms,
    mandate: { expiry: decisionAt + 7200 }, market: config, snapshot,
    candidate, candidates: [{ id: 'HOLD', label: 'Hold', score: '0', eligible: true }, candidate],
    coordination, requestedExpiry: decisionAt + 3600, now: decisionAt,
  });
  return { decision: prepared.decision, proposal: { ...prepared.proposal, sequence: 14 }, decisionAt };
}

function recordedFetch(model) {
  if (model?.model == null || model?.executionSafe == null || model?.evidenceMatch == null || model?.policyBreach == null) {
    throw new Error('The recorded evidence has no complete Risk Officer answer');
  }
  return async () => Response.json({
    model: model.model,
    answers: {
      verdict: { type: 'choice', choice: model.verdict, confidence: model.confidence,
        probabilities: model.probabilities ?? {} },
      evidence_match: { type: 'noul', noul: model.evidenceMatch },
      execution_safe: { type: 'noul', noul: model.executionSafe },
      policy_breach: { type: 'noul', noul: model.policyBreach },
    },
    usage: model.usage ?? null,
  });
}

const recorded = JSON.parse(readFileSync(recordedPath, 'utf8'));
const input = live ? syntheticDecision() : { decision: recorded.decision, proposal: recorded.proposal,
  decisionAt: recorded.decisionAt };
if (!input.decision?.id || !input.proposal?.sequence) {
  throw new Error('The recorded evidence has no prepared decision and proposal');
}
const review = await reviewDeskProposal({
  decision: input.decision, proposal: input.proposal, now: input.decisionAt,
  ...(live ? {} : { apiKey: 'recorded-replay', fetchImpl: recordedFetch(recorded.review?.model) }),
});
const verdict = reviewedDeskVerdict(input.decision, input.proposal.sequence, review);
const evidence = {
  ...(live ? {} : recorded),
  schemaVersion: 1,
  evidenceClass: 'synthetic-replay',
  capturedAt: live ? new Date().toISOString() : recorded.capturedAt,
  note: 'Synthetic near-limit snapshot for the Risk Officer review. It is not a live market recommendation, owner approval, settlement or ledger decision.',
  decisionAt: input.decisionAt,
  decision: input.decision,
  proposal: input.proposal,
  review,
  verdict,
  replay: live ? { mode: 'live-model-call', at: new Date().toISOString() } : {
    mode: 'recorded-answer', source: basename(recordedPath), originalCapturedAt: recorded.capturedAt,
    originalDeterministic: recorded.review.deterministic, originalModelVerdict: recorded.review.model.modelVerdict,
    at: new Date().toISOString(),
  },
  checked: {
    deterministicApproved: review.deterministic?.status === 'APPROVE',
    modelVerdict: review.model?.verdict,
    modelExecutionSafe: review.model?.executionSafe,
    modelPolicyBreach: review.model?.policyBreach,
    finalStatus: review.status,
  },
};
const passed = live ? review.model.modelVerdict != null :
  review.model.modelVerdict === recorded.review.model.modelVerdict && review.status === recorded.review.status;
if (passed && out) writeFileSync(out, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx', mode: 0o644 });
console.log(JSON.stringify({ out: passed ? out ?? null : null, mode: evidence.replay.mode,
  decisionId: input.decision.id, status: review.status, reason: review.reason, model: review.model,
  originalDeterministic: evidence.replay.originalDeterministic, deterministic: review.deterministic }, null, 2));
if (!passed) {
  console.error('The model response was unavailable or the recorded verdict did not reproduce.');
  process.exitCode = 1;
}
