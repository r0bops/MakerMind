import { replayDecision } from './replay-engine.mjs';

export function createShadowReport(fixture, { scenarioId, strategyId, maxReductionBps }) {
  if (!Number.isSafeInteger(maxReductionBps) || maxReductionBps < 0 || maxReductionBps > 10_000) {
    throw new Error('Maximum reduction must be between 0 and 100 percent');
  }
  const scenario = fixture.scenarios.find(({ id }) => id === scenarioId);
  if (!scenario || !fixture.actions.some(({ id }) => id === strategyId)) throw new Error('Unknown scenario or strategy');
  const replay = replayDecision({ ...fixture, mandate: { ...fixture.mandate, maxReductionBps } }, scenario);
  const alternatives = replay.alternatives.map((alternative, index) => ({
    ...alternative, reduceBps: Number(fixture.actions[index].reduceBps), cost: alternative.gas + alternative.otherCost,
  }));
  const selected = alternatives.find(({ id }) => id === replay.decision);
  return {
    mode: 'modeled-shadow-report', scenario: replay.scenario, fixture: replay.fixture, snapshotBlock: replay.snapshotBlock,
    serial: replay.serial, ticks: replay.ticks, horizonSeconds: replay.horizonSeconds, maxReductionBps,
    lpStrategy: alternatives.find(({ id }) => id === strategyId), makerMind: selected, holding: replay.benchmark,
    forecast: scenario.forecast, startingInventory: replay.startingInventory, alternatives,
  };
}
