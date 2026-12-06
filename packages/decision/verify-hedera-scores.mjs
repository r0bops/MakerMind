#!/usr/bin/env node
// Reproduce the deterministic Quant scores recorded in a Hedera decision.
//
//   node packages/decision/verify-hedera-scores.mjs docs/evidence/hedera-fresh-decision-2026-12-05.json
//
// The command checks the recorded scoring SHA-256 and Git commit, then re-runs
// the shared versus-hold arithmetic on every recorded candidate input. A changed
// implementation or a hand-edited score fails.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { scoreReduction, verifyReductionScores } from './hedera-decision-score.mjs';
import { scoringCommitHash, scoringManifest } from './scoring-fingerprint.mjs';

const argument = process.argv[2] ?? new URL('../../docs/evidence/hedera-fresh-decision-2026-12-05.json', import.meta.url).pathname;
const fallback = fileURLToPath(new URL(`../../${argument}`, import.meta.url));
const path = existsSync(argument) ? argument : fallback;
const decision = JSON.parse(readFileSync(path, 'utf8'));
const manifest = scoringManifest(decision.quant?.version);
const failures = [];
if (!decision.quant?.sha256) failures.push('The decision has no recorded Quant fingerprint');
else if (decision.quant.sha256 !== manifest.sha256) {
  failures.push(`The recorded scoring source differs: recorded ${decision.quant.sha256}, current ${manifest.sha256}`);
}
if (!decision.quant?.commit) failures.push('The decision has no recorded Git commit');
else {
  try {
    if (scoringCommitHash(decision.quant.commit, decision.quant.version) !== decision.quant.sha256) {
      failures.push('The recorded commit does not contain the fingerprinted scoring sources');
    }
  } catch {
    failures.push('The recorded commit is unavailable in this checkout');
  }
}
const saved = decision.candidates?.filter(c => c.scoreInput && c.scoreOutput);
const candidates = decision.scoring?.candidates ?? (saved?.length ? saved : null) ?? (decision.candidates ?? [])
  .filter((candidate) => candidate.terms?.amount0 != null && candidate.terms?.amount1 != null)
  .map((candidate) => ({
    id: candidate.id,
    score: candidate.score,
    scoreInput: {
      amount0: candidate.terms.amount0, amount1: candidate.terms.amount1,
      poolPriceBaseUnits: decision.pool?.priceBaseUnits,
      referencePriceBaseUnits: decision.reference?.priceBaseUnits,
      costs: '0',
    },
    scoreOutput: null,
  }));
if (!candidates.length) failures.push('The decision has no recorded scoring candidates');
const checkable = candidates.map((candidate) => {
  if (candidate.scoreOutput) return candidate;
  const input = candidate.scoreInput;
  if (!input?.poolPriceBaseUnits || !input?.referencePriceBaseUnits) return candidate;
  const scoreOutput = scoreReduction(input).output;
  if (candidate.score != null && candidate.score !== scoreOutput.versusHold) {
    failures.push(`${candidate.id} recorded score ${candidate.score} differs from ${scoreOutput.versusHold}`);
  }
  return { ...candidate, scoreOutput };
});
const reproduced = verifyReductionScores(checkable);
failures.push(...reproduced.failures);
const report = {
  verified: failures.length === 0,
  decisionId: decision.decisionId ?? null,
  file: path,
  scoring: manifest,
  recorded: decision.quant ?? null,
  candidates: checkable.map(({ id, score, scoreOutput }) => ({ id, score, versusHold: scoreOutput?.versusHold ?? null })),
  failures,
};
console.log(JSON.stringify(report, null, 2));
if (failures.length) process.exitCode = 1;
