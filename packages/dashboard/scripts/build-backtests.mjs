// Turns the backtest engine's --series output into the two files the desk page plays.
//   node packages/decision/historical-backtest.mjs data --series | node packages/dashboard/scripts/build-backtests.mjs
import { compareRiskPolicies } from '../../decision/risk-officer-replay.mjs';
import holdout from '../../decision/fixtures/usdc-risk-holdout-kraken-2023-03.json' with { type: 'json' };
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const runs = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const names = { 'usdc-depeg-2023-03': 'depeg', 'hims-squeeze-2026-08': 'hims' };
const round = (value, digits) => Number(value.toFixed(digits));

const counterfactual = await compareRiskPolicies({ id: 'post-event-holdout', opening: holdout.points[0], closing: holdout.points.at(-1) });
const riskHoldout = {
  start: counterfactual.opening.sampleAfterUtc, end: counterfactual.closing.sampleAfterUtc,
  rules: counterfactual.rules.action, reviewed: counterfactual.riskOfficer.action, reason: counterfactual.riskOfficer.reason,
  values: Object.fromEntries(Object.entries(counterfactual.values).map(([key, value]) => [key, Number(value) / 1e6])),
};

for (const run of runs) {
  const step = Math.ceil(run.series.length / 720);
  const keep = new Set(run.events.map(({ at }) => at));
  const series = run.series.filter((point, index) => index % step === 0 || keep.has(point.at) || index === run.series.length - 1)
    .map((point) => [Date.parse(point.at), round(point.mark, 6), round(point.poolPrice ?? point.mark, 6),
      round(point.hold, 2), round(point.static, 2), round(point.rule, 2), round(point.makerMind, 2)]);
  const out = {
    event: run.event, market: run.market, start: run.start, end: run.end, initialCapital: run.initialCapital,
    range: run.assumedPosition, settings: run.settings, source: run.responseSource, ruleMoves: run.ruleMoves,
    columns: ['at', 'mark', 'poolPrice', 'hold', 'static', 'rule', 'makerMind'], series, events: run.events,
    strategies: run.strategies, riskHoldout, hourlyCloses: run.hourlyCloses ?? null,
  };
  const file = fileURLToPath(new URL(`../public/backtests/${names[run.event]}.json`, import.meta.url));
  writeFileSync(file, JSON.stringify(out));
  console.log(file, series.length, 'points');
}
