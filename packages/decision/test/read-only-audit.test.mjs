import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrivateKey } from '@hiero-ledger/sdk';
import { canonical, sha256, signRecord } from '../trail.mjs';
import { readOnlyAuditPayload } from '../read-only-audit.mjs';
import evidence from '../../../docs/evidence/hedera-fresh-decision-2026-12-05.json' with { type: 'json' };
import { scoringManifest } from '../scoring-fingerprint.mjs';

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
