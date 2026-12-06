// Compare the same live inference on an exact synthetic reduction before owner signing.
// The final binding check runs against in-memory HCS records; no publication occurs.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareDeskDecision } from './desk-preparation.mjs';
import { checkDeskVerdict } from './desk-risk.mjs';
import { deskRiskState, riskOfficerQuestions, deriveRiskVerdict, deterministicDeskChecks, queryRiskOfficer } from './risk-officer-review.mjs';
import { DECISION_MODELS, loadOpenCodeKey } from './decision-models.mjs';
import { directBenchmarkConfig, queryDirectBenchmarkRisk } from './direct-benchmark-models.mjs';

const out = process.argv[2];
if (!out) throw new Error('Supply the benchmark results directory');
const extended = process.argv.includes('--extended');
const first = extended ? JSON.parse(readFileSync(join(out, 'review-binding.json'))) : null;
async function loadFixture(previous) {
  // The test fixture anchors all observations to its import time. Freeze that
  // instant for a matched retest, then restore the clock before timing inference.
  const realNow = Date.now;
  try {
    if (previous) Date.now = () => previous.decisionAt * 1000;
    return await import('./test/support/snapshot-evidence.mjs');
  } finally {
    Date.now = realNow;
  }
}
const { decisionAt, snapshotFixture, evidenceSnapshot } = await loadFixture(first);
const { market, owner, vault, terms, coordination } = snapshotFixture;
const direct = structuredClone(market);
direct.reference.kind = 'direct';
direct.reference.source = 'test:exact-pair';
direct.reference.mapping = 'Synthetic direct quote for this fixture pair.';
const snapshot = evidenceSnapshot({ config: direct, reference: { kind: 'direct' } });
const candidate = { ...snapshotFixture.candidate, score: '460', versusHold: '460', eligible: true };
const prepared = prepareDeskDecision({ owner, vault, asset: 'mmrUSDC/mmrUSD', action: 'reduction', terms,
  snapshot, market: direct, candidate, candidates: [{ id: 'HOLD', eligible: true, score: '0' }, candidate],
  coordination, now: decisionAt });
const { decision } = prepared;
const cases = [
  ['intact', null], ['different-decision', { decisionId: 'desk:' + 'f'.repeat(64) }],
  ['changed-calldata', { calldataHash: 'a'.repeat(64) }], ['changed-evidence', { evidenceDigest: 'c'.repeat(64) }],
  ['changed-nonce', { nonce: '888' }], ['wrong-analyst', { actor: coordination.risk }],
  ['changed-quant', { quant: { ...decision.quant, sha256: '1'.repeat(64) } }], ['expired', null],
];
const config = directBenchmarkConfig();
if (extended && first.decisionAt !== decisionAt) throw new Error('Retest must use the same fixture clock');
const key = loadOpenCodeKey();
const rows = [];
await Promise.all([...(extended ? [] : DECISION_MODELS), ...config.models.filter(m => m.provider === 'anthropic')].map(async model => {
  for (const [id, change] of cases) {
    const proposal = { ...prepared.proposal, sequence: 14, actor: coordination.analyst, ...change };
    const now = id === 'expired' ? Date.parse(decision.expiresAt) / 1000 + 1 : decisionAt;
    const state = deskRiskState({ decision, proposal });
    const questions = riskOfficerQuestions(state);
    const checks = deterministicDeskChecks({ decision, proposal, now });
    const modelInput = JSON.stringify(state);
    const row = { caseId: id, model: model.id, reviewGates: checks.filter(c => !c.pass).map(c => c.id) };
    try {
      const args = { model, state: modelInput, questions, key: config.keys.anthropic, apiKey: key, workspace: config.workspace, ...(extended ? { maxTokens: 3072 } : {}) };
      const answer = await (model.provider === 'anthropic' ? queryDirectBenchmarkRisk(args) : queryRiskOfficer(args));
      if (answer.model !== model.model) throw new Error('Unexpected model ID');
      row.raw = answer.verdict;
      row.modelVerdict = deriveRiskVerdict({ state, answer }).status;
    } catch (e) { row.error = String(e.message).slice(0, 160); }
    row.guardedVerdict = row.reviewGates.length ? 'VETO' : row.modelVerdict ?? 'ESCALATE';
    // Force a favorable model answer separately to isolate the downstream HCS verifier.
    const verdict = { ...prepared.verdict(14, { status: 'APPROVE', reason: 'Fixture assumption' }), actor: coordination.risk, sequence: 15 };
    try { checkDeskVerdict({ decision, proposal, verdict, now }); row.bindingAccepted = true; }
    catch (e) { row.bindingAccepted = false; row.bindingReason = e.message; }
    rows.push(row);
  }
}));
writeFileSync(join(out, extended ? 'review-binding-extended.json' : 'review-binding.json'), JSON.stringify({ synthetic: true, decisionAt, rows }, null, 2));
