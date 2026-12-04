import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { replayDecision } from './replay-engine.mjs';

export { replayDecision };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/saucerswap-replay.json', import.meta.url), 'utf8'));
  const scenarios = process.argv[2] ? fixture.scenarios.filter(({ id }) => id === process.argv[2]) : fixture.scenarios;
  if (scenarios.length === 0) throw new Error(`Unknown replay scenario ${process.argv[2]}`);
  const results = scenarios.map((scenario) => replayDecision(fixture, scenario));
  console.log(JSON.stringify(results, (_, value) => typeof value === 'bigint' ? value.toString() : value, 2));
}
