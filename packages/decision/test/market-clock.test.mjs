import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { marketSchedule, runMarketClock } from '../market-clock.mjs';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/usdc-depeg-kraken-2023-03.json', import.meta.url), 'utf8'));

test('historical prices retain their recorded timestamps when the clock speed changes', () => {
  const points = marketSchedule(fixture, 1800);
  const faster = marketSchedule(fixture, 3600);
  assert.equal(points[0].dueMs, 0);
  assert.equal(points.length, 17);
  assert.deepEqual(points.map(({ tradeId }) => tradeId), fixture.points.map(({ tradeId }) => tradeId));
  assert.equal(points.at(-1).dueMs, 2 * faster.at(-1).dueMs);
  assert.ok(points.some(({ priceUsdPerUsdc }) => Number(priceUsdPerUsdc) < 0.93));
});

test('the replay clock uses absolute deadlines and does not accumulate action latency', async () => {
  const points = fixture.points.slice(0, 3);
  const subset = { ...fixture, points };
  const planned = marketSchedule(subset, 3600);
  const actual = [];
  let time = 0;
  await runMarketClock(subset, 3600, (point) => {
    actual.push([point.tradeId, time]);
    time += 100;
  }, { now: () => time, sleep: (ms) => { time += ms; } });
  assert.deepEqual(actual, planned.map(({ tradeId, dueMs }) => [tradeId, dueMs]));
  assert.throws(() => marketSchedule(subset, 0), /positive replay speed/);
  assert.throws(() => marketSchedule({ ...fixture, points: [points[1], points[0]] }, 3600), /increasing/);
});
