#!/usr/bin/env node
// Derive the exact live decision before the Analyst and Risk Officer publish.
//
//   node packages/decision/prepare-desk-decision.mjs operator-plan.json \
//     [--proposal-sequence=14 --verdict=APPROVE --reason=WITHIN_MANDATE] [--out=prepared.json]
//
// The command is read-only and needs no key. It writes the owner-scoped decision
// ID, the v2 HCS-10 action binding, the Quant SHA-256 and Git commit, the exact
// candidate calldata, and the expiry shared by the ledger, HCS records and owner
// wallet review. After the Analyst publishes the proposal, pass its sequence to
// emit the final Risk Officer verdict payload.
import { readFileSync, writeFileSync } from 'node:fs';
import { readPaidWindow } from './paid-window-handoff.mjs';
import { deskActionBinding } from './coordination.mjs';
import { assertPreparedBoundary, deskProposalPayload, deskVerdictPayload, prepareDeskDecision } from './desk-preparation.mjs';

const input = process.argv[2];
if (!input) throw new Error('Use prepare-desk-decision.mjs <operator-plan.json>');
const plan = JSON.parse(readFileSync(input, 'utf8'));
const sequenceArg = process.argv.find((arg) => arg.startsWith('--proposal-sequence='))?.slice('--proposal-sequence='.length);
const proposalSequence = sequenceArg == null ? null : Number(sequenceArg);
if (proposalSequence != null && (!Number.isSafeInteger(proposalSequence) || proposalSequence <= 0)) {
  throw new Error('--proposal-sequence must be a positive integer');
}
const prepared = prepareDeskDecision({
  owner: plan.owner,
  vault: plan.vault,
  network: plan.network ?? 'hedera:testnet',
  asset: plan.asset,
  action: plan.action ?? 'reduction',
  terms: plan.terms,
  mandate: plan.mandate,
  authorization: plan.authorization,
  market: plan.market,
  snapshot: plan.snapshot,
  candidate: plan.candidate,
  candidates: plan.candidates,
  coordination: plan.coordination,
  requestedExpiry: plan.expiresAt,
});
const offerPath = process.argv.find(arg => arg.startsWith('--paid-window='))?.slice('--paid-window='.length);
const payment = process.argv.find(arg => arg.startsWith('--payment='))?.slice('--payment='.length);
if (Boolean(offerPath) !== Boolean(payment)) throw new Error('Supply both --paid-window and --payment');
let signalOffer;
if (offerPath) {
  signalOffer = JSON.parse(readFileSync(offerPath, 'utf8'));
  prepared.decision.paidSignal = await readPaidWindow(prepared.decision, signalOffer, payment);
  prepared.action = deskActionBinding(prepared.decision);
  prepared.proposal = deskProposalPayload(prepared.decision);
  prepared.verdictTemplate = deskVerdictPayload(prepared.decision, null);
}
const status = process.argv.find((arg) => arg.startsWith('--verdict='))?.slice('--verdict='.length);
const reason = process.argv.find((arg) => arg.startsWith('--reason='))?.slice('--reason='.length);
const verdict = proposalSequence == null ? prepared.verdictTemplate : prepared.verdict(proposalSequence, { status, reason });
const result = {
  schemaVersion: 1,
  preparedAt: new Date().toISOString(),
  decision: prepared.decision,
  ...(signalOffer ? { signalOffer } : {}),
  action: prepared.action,
  proposal: prepared.proposal,
  verdict,
  publication: {
    order: ['PROPOSAL', 'RISK_VERDICT'],
    proposalNeedsSequence: proposalSequence == null,
    note: 'Publish the proposal first, then pass its HCS sequence to emit the exact verdict payload.',
  },
};
assertPreparedBoundary({ ...prepared, verdictTemplate: verdict });
const output = process.argv.find((arg) => arg.startsWith('--out='))?.slice('--out='.length);
if (output) {
  writeFileSync(output, JSON.stringify(result, null, 2) + '\n', { mode: 0o644 });
  console.log(`Wrote ${output}`);
} else console.log(JSON.stringify(result, null, 2));
