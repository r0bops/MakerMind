#!/usr/bin/env node
// Reproduce a recorded Quant score and reject a changed implementation.
//
//   node packages/decision/verify-scoring.mjs [fixture.json]
//
// The fixture records the scoring source SHA-256, the Git commit and the exact
// expected output. Verification fails when the source digest differs, so a
// decision cannot be re-labelled with a different scoring implementation.
import { deepStrictEqual } from 'node:assert';
import { readFileSync } from 'node:fs';
import { scoreFixture } from './quant-scoring.mjs';
import { scoringManifest, scoringCommitHash } from './scoring-fingerprint.mjs';

const fixturePath = process.argv[2] ?? new URL('./fixtures/quant-scoring.json', import.meta.url);
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
const manifest = scoringManifest();
const failures = [];

if (!fixture.recorded?.sha256) failures.push('The fixture has no recorded scoring fingerprint.');
else if (fixture.recorded.sha256 !== manifest.sha256) {
  failures.push(`Scoring source changed: recorded ${fixture.recorded.sha256}, current ${manifest.sha256}.`);
}
if (fixture.recorded?.version && fixture.recorded.version !== manifest.version) {
  failures.push(`Scoring version changed: recorded ${fixture.recorded.version}, current ${manifest.version}.`);
}

const { output } = scoreFixture(fixture.input);
try {
  deepStrictEqual(output, fixture.expected);
} catch {
  failures.push(`Recorded scores do not reproduce.\n  expected ${JSON.stringify(fixture.expected)}\n  actual   ${JSON.stringify(output)}`);
}

let commitMatches = false;
try {
  commitMatches = scoringCommitHash(fixture.recorded?.commit) === fixture.recorded?.sha256;
} catch {
  failures.push('The recorded commit or scoring files are unavailable. Run the verifier from a checkout with the recorded revision.');
}
if (!commitMatches) failures.push('The recorded commit does not contain the fingerprinted scoring sources.');
const report = {
  verified: failures.length === 0,
  fixture: String(fixturePath),
  scoring: manifest,
  recordedCommit: fixture.recorded?.commit ?? null,
  commitMatches,
  scores: output,
  failures,
};
console.log(JSON.stringify(report, null, 2));
if (failures.length) process.exitCode = 1;
