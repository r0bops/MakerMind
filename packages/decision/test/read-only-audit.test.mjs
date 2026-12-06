import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrivateKey } from '@hiero-ledger/sdk';
import { canonical, sha256, signRecord } from '../trail.mjs';
import { readOnlyAuditPayload } from '../read-only-audit.mjs';
import evidence from '../../../docs/evidence/hedera-fresh-decision-2026-12-05.json' with { type: 'json' };
import { scoringManifest } from '../scoring-fingerprint.mjs';

import { verifyHederaScoreRecord } from '../hedera-score-record.mjs';
import { scoreReduction } from '../hedera-decision-score.mjs';

test('proposal and verdict bind the saved decision and Quant revision in a single HCS message', () => {
  const key = PrivateKey.generateECDSA();
  const decision = { ...evidence, quant: scoringManifest() };
  const context = { v: 1, network: 'hedera:testnet', decisionId: decision.decisionId };
  for (const type of ['PROPOSAL', 'RISK_VERDICT']) {
    const payload = readOnlyAuditPayload(decision, context, type, { asset: 'test LP', verdict: 'ESCALATE', reason: 'x'.repeat(2000) });
    assert.equal(payload.decisionHash, sha256(decision));
    assert.deepEqual(payload.quant, [decision.quant.version, decision.quant.sha256, decision.quant.commit]);
    assert.ok(Buffer.byteLength(canonical(signRecord(context, type, payload, key))) <= 1024);
    if (type === 'PROPOSAL') assert.deepEqual(payload.scores.map(([id]) => id), ['HOLD', 'REDUCE_25', 'REDUCE_50']);
    else assert.equal(payload.settlement, 'NONE');
  }
  assert.throws(() => readOnlyAuditPayload({ ...decision, quant: { ...decision.quant, sha256: 'a'.repeat(64) } }, context, 'PROPOSAL', {}), /reproducible/);
});

function structuredDecision() {
  const decision = structuredClone(evidence);
  decision.quant = scoringManifest('quant-scoring-v2');
  const rows = decision.candidates.filter(row => row.id.startsWith('REDUCE_'));
  for (const row of rows) {
    const { amount0, amount1 } = row.terms;
    const { input, output } = scoreReduction({ version: 2, amount0, amount1, retained0: amount0,
      retained1: amount1, networkCost: '7', feePips: decision.pool.fee,
      referencePriceBaseUnits: decision.reference.priceBaseUnits });
    Object.assign(row, { scoreInput: input, scoreOutput: output, score: output.versusHold });
    row.terms.score = row.score;
  }
  decision.scoring = { candidates: rows.map(({ id, score, scoreInput, scoreOutput }) =>
    structuredClone({ id, score, scoreInput, scoreOutput })) };
  decision.rejected = rows.map(({ id, score }) => ({ id, score }));
  return decision;
}

test('reproduces full current and historical menus, independent of JSON property order', () => {
  const legacy = { ...evidence, quant: scoringManifest() };
  assert.deepEqual(verifyHederaScoreRecord(legacy).candidates.map(row => row.versusHold), ['-24409', '-48817']);
  const decision = structuredDecision();
  decision.scoring.candidates.reverse();
  const row = decision.scoring.candidates[0];
  row.scoreOutput = Object.fromEntries(Object.entries(row.scoreOutput).reverse());
  assert.equal(verifyHederaScoreRecord(decision).verified, true);
  delete decision.scoring;
  assert.equal(verifyHederaScoreRecord(decision).verified, true);
});

test('rejects inconsistent evidence before publication even when another row reproduces', () => {
  for (const mutate of [
    d => d.scoring.candidates.pop(),
    d => d.scoring.candidates.push(d.scoring.candidates[0]),
    d => { d.scoring.candidates[0].id = 'unexpected'; },
    d => { d.scoring.candidates[0].scoreInput.amount0 = '100'; },
    d => { d.candidates[1].score = '10'; },
    d => { delete d.candidates[1].scoreOutput; },
    d => { d.candidates[2].terms.amount1 = '1'; },
    d => { d.reference.priceBaseUnits = '1'; },
    d => { d.rejected[0].score = '2'; },
    d => { d.candidates[0].score = '-1'; },
    d => { d.selected.id = 'HOLD'; },
    d => { d.scoring.candidates[0].scoreInput.retained0 = null; },
  ]) {
    const decision = structuredDecision();
    mutate(decision);
    assert.equal(verifyHederaScoreRecord(decision).verified, false);
    assert.throws(() => readOnlyAuditPayload(decision, {}, 'PROPOSAL', {}));
  }
  const legacy = structuredClone(evidence);
  legacy.quant = scoringManifest();
  delete legacy.candidates[2].score;
  assert.equal(verifyHederaScoreRecord(legacy).verified, false);
});
