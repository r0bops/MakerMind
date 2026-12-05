import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { serializeDeskHcsMessage } from '../desk-preparation.mjs';

const script = new URL('../replay-risk-officer.mjs', import.meta.url);

test('the recorded Risk Officer answer replays offline as a model-led veto over a passing deterministic gate', () => {
  const directory = mkdtempSync(join(tmpdir(), 'makermind-risk-replay-'));
  try {
    const out = join(directory, 'risk.json');
    const result = spawnSync(process.execPath, [script.pathname, `--out=${out}`], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const evidence = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(evidence.evidenceClass, 'synthetic-replay');
    assert.equal(evidence.review.status, 'VETO');
    assert.equal(evidence.review.deterministic.status, 'APPROVE');
    assert.equal(evidence.review.model.model, 'gemini-decision-1');
    assert.equal(evidence.verdict.reviewer, 'gemini-decision-1');
    assert.equal(evidence.verdict.proposalSequence, 14);
    const { risk, riskInbound } = evidence.decision.coordination;
    const message = serializeDeskHcsMessage(evidence.verdict, `${riskInbound}@${risk}`);
    assert.ok(Buffer.byteLength(message) <= 1024);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
