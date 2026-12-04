import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createShadowReport } from '../shadow-report.mjs';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/saucerswap-replay.json', import.meta.url), 'utf8'));

test('uses the LP limit for the recommendation while retaining the chosen counterfactual and hold benchmark', () => {
  const report = createShadowReport(fixture, { scenarioId: 'weekend-shock', strategyId: 'reduce-60', maxReductionBps: 3050 });
  assert.equal(report.makerMind.id, 'reduce-30');
  assert.equal(report.makerMind.terminalValue, 10_487_082n);
  assert.equal(report.lpStrategy.terminalValue, 10_808_902n);
  assert.equal(report.lpStrategy.veto, 'MANDATE_SIZE_LIMIT');
  assert.equal(report.holding.terminalValue, 11_249_997n);
  assert.equal(fixture.mandate.maxReductionBps, 6000);
});
