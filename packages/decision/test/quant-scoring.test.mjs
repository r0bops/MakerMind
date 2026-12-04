import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { scoreFixture } from '../quant-scoring.mjs';
import { scoringManifest, scoringSourceHash } from '../scoring-fingerprint.mjs';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/quant-scoring.json', import.meta.url), 'utf8'));
const verifier = new URL('../verify-scoring.mjs', import.meta.url);

test('the recorded Quant fixture reproduces and carries the current source fingerprint', () => {
  assert.equal(scoringSourceHash(), fixture.recorded.sha256);
  const first = scoreFixture(fixture.input);
  const second = scoreFixture(fixture.input);
  assert.deepEqual(first, second);
  assert.deepEqual(first.output, fixture.expected);
  assert.equal(first.output.route.chosen, 'rest');
  assert.ok(first.output.hourlyLvr > 0);
});

test('the scoring output is stable when the input object key order changes', () => {
  const reordered = Object.fromEntries(Object.entries(fixture.input).reverse());
  assert.deepEqual(scoreFixture(reordered).output, fixture.expected);
});

test('the verification command accepts the recorded scores and rejects a changed fingerprint', () => {
  const pass = spawnSync(process.execPath, [verifier.pathname], { encoding: 'utf8' });
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /"verified": true/);

  const directory = mkdtempSync(join(tmpdir(), 'makermind-scoring-'));
  try {
    const changed = { ...fixture, recorded: { ...fixture.recorded, sha256: '0'.repeat(64) } };
    const path = join(directory, 'changed.json');
    writeFileSync(path, JSON.stringify(changed));
    const fail = spawnSync(process.execPath, [verifier.pathname, path], { encoding: 'utf8' });
    assert.equal(fail.status, 1);
    assert.match(fail.stdout, /Scoring source changed/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the desk and the worker use the same scoring functions', async () => {
  const desk = await import('../../dashboard/lib/desk-engine.js');
  const worker = await import('../quant-scoring.mjs');
  assert.equal(desk.positionValue, worker.positionValue);
  assert.equal(desk.hourlyFees, worker.hourlyFees);
  assert.equal(desk.hourlyLvr, worker.hourlyLvr);
  assert.equal(desk.expectedNet, worker.expectedNet);
  assert.equal(desk.routeCosts, worker.routeCosts);
  assert.equal(desk.stayProbability, worker.stayProbability);
  assert.ok(scoringManifest().sha256);
});
