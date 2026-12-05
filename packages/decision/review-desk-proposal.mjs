#!/usr/bin/env node
// Ask the independent AI Risk Officer to review one prepared desk decision.
//
//   node packages/decision/review-desk-proposal.mjs prepared.json \
//     --proposal-sequence=14 [--model=gemini-decision-1] [--out=prepared-verdict.json]
//
// The command reads the immutable prepared decision and the published Analyst
// proposal sequence, calls Gemini Decision through OpenCode Go, and writes the
// exact RISK_VERDICT payload for publication by publish-desk-hcs.mjs. It never
// signs, publishes or executes anything.
import { readFileSync, writeFileSync } from 'node:fs';
import { assertPreparedBoundary, deskVerdictPayload, serializeDeskHcsMessage } from './desk-preparation.mjs';
import { RISK_OFFICER_MODEL, reviewDeskProposal } from './risk-officer-review.mjs';

const input = process.argv[2];
if (!input) throw new Error('Use review-desk-proposal.mjs <prepared.json> --proposal-sequence=<n>');
const prepared = JSON.parse(readFileSync(input, 'utf8'));
const sequenceArg = process.argv.find((arg) => arg.startsWith('--proposal-sequence='))?.slice('--proposal-sequence='.length);
const proposalSequence = Number(sequenceArg);
if (!Number.isSafeInteger(proposalSequence) || proposalSequence <= 0) {
  throw new Error('--proposal-sequence must be the positive HCS sequence of the Analyst proposal');
}
if (prepared.proposal?.decisionId !== prepared.decision?.id) {
  throw new Error('The prepared file does not contain the matching Analyst proposal');
}
assertPreparedBoundary(prepared);

const modelName = process.argv.find((arg) => arg.startsWith('--model='))?.slice('--model='.length);
const model = modelName ? { ...RISK_OFFICER_MODEL, model: modelName } : RISK_OFFICER_MODEL;
const review = await reviewDeskProposal({ decision: prepared.decision, proposal: prepared.proposal, model });
const verdict = deskVerdictPayload(prepared.decision, proposalSequence,
  { status: review.status, reason: review.reason });
// Attribution inside the bounded HCS record. These fields do not change the v2
// binding; the executor still verifies the identity from the connection/payer.
verdict.reviewer = review.model.model ?? model.model;
const output = {
  ...prepared,
  verdict,
  riskReview: review,
  publication: {
    ...(prepared.publication ?? {}),
    proposalNeedsSequence: false,
    riskReview: { model: review.model.model ?? model.model, status: review.status,
      reason: review.reason, reviewedAt: review.reviewedAt },
    next: 'Publish the verdict with publish-desk-hcs.mjs risk <prepared-verdict.json> from the Risk Officer key.',
  },
};
assertPreparedBoundary(output);
// Fail before publication if the exact verdict, including its attribution,
// does not fit the bounded HCS-10 envelope.
serializeDeskHcsMessage(verdict, `${prepared.decision.coordination.riskInbound}@${prepared.decision.coordination.risk}`);
const out = process.argv.find((arg) => arg.startsWith('--out='))?.slice('--out='.length);
if (out) {
  writeFileSync(out, JSON.stringify(output, null, 2) + '\n', { mode: 0o644 });
  console.log(`Wrote ${out}`);
} else console.log(JSON.stringify(output, null, 2));
console.log(JSON.stringify({ decisionId: review.decisionId, status: review.status, reason: review.reason,
  model: review.model, checks: review.checks }, null, 2));
