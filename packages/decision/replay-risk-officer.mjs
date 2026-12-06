#!/usr/bin/env node
// Reproduce the labelled Risk Officer veto for issue #71.
//
//   node replay-risk-officer.mjs                 # offline replay of the recorded answer
//   node replay-risk-officer.mjs --live          # fresh Gemini call (needs OPENCODE_API_KEY)
//
// The snapshot is synthetic and sits one basis point inside the 300 bps
// divergence policy limit. The deterministic checks pass: the snapshot is
// READY, the reference is a timestamped provider observation, the proposal is
// bound, and the divergence is inside the limit. The recorded reviewer answer
// rejects the exact action, which is the model-led case the deterministic
// checks alone did not resolve. This is not a live market recommendation,
// owner approval or settlement.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { prepareDeskDecision, deskVerdictPayload } from './desk-preparation.mjs';
import { reviewDeskProposal } from './risk-officer-review.mjs';
import { decisionAt, evidenceSnapshot, snapshotFixture } from './test/support/snapshot-evidence.mjs';

const args = process.argv.slice(2);
const live = args.includes('--live');
const recordedPath = args.find((arg) => arg.startsWith('--recorded='))?.slice('--recorded='.length)
  ?? new URL('../../docs/evidence/risk-officer-veto-2026-12-05.json', import.meta.url).pathname;
const out = args.find((arg) => arg.startsWith('--out='))?.slice('--out='.length)
  ?? new URL('../../docs/evidence/risk-officer-veto-2026-12-05.json', import.meta.url).pathname;

function syntheticDecision() {
  const { market, owner, vault, terms, coordination } = snapshotFixture;
  const config = { ...market, reference: { source: 'test:exact-pair', kind: 'provider-feed', mapping: 'Synthetic fixture pair' } };
  const snapshot = evidenceSnapshot({ config,
    reference: {
      source: config.reference.source,
      kind: 'provider-feed',
      priceBaseUnits: '100480000',
      observedAt: decisionAt,
      observationKind: 'provider-timestamp',
      snapshot: 'synthetic:near-limit:USDC/USD',
    },
  });
  if (snapshot.status !== 'READY') throw new Error(`The synthetic near-limit snapshot is ${snapshot.reason}`);
  const prepared = prepareDeskDecision({
    owner, vault, network: 'hedera:testnet', asset: 'saucerswap', action: 'reduction', terms,
    mandate: { expiry: decisionAt + 7200 }, market: config, snapshot,
    candidate: { ...snapshotFixture.candidate, score: '-12345', versusHold: '-12345', eligible: true, reason: null },
    candidates: [{ id: 'HOLD', label: 'Hold', score: '0', versusHold: '0', eligible: true, reason: null },
      { ...snapshotFixture.candidate, score: '-12345', versusHold: '-12345', eligible: true, reason: null }],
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
const verdict = deskVerdictPayload(input.decision, input.proposal.sequence,
  { status: review.status, reason: review.reason });
verdict.reviewer = review.model?.model ?? null;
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
const passed = review.status === 'VETO' && review.deterministic?.status === 'APPROVE';
if (passed) writeFileSync(out, JSON.stringify(evidence, null, 2) + '\n', { mode: 0o644 });
console.log(JSON.stringify({ out: passed ? out : null, mode: evidence.replay.mode,
  decisionId: input.decision.id, status: review.status, reason: review.reason, model: review.model,
  deterministic: review.deterministic }, null, 2));
if (!passed) {
  console.error('The Risk Officer did not reproduce a model-led veto over a passing deterministic gate.');
  process.exitCode = 1;
}
