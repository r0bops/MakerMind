import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout } from 'node:timers/promises';

export function marketSchedule(fixture, speed) {
  if (fixture.mode !== 'replayed-market' || fixture.points.length === 0 || !Number.isFinite(speed) || speed <= 0) {
    throw new Error('A dated market fixture and positive replay speed are required');
  }
  let previous;
  const origin = BigInt(fixture.points[0].tradeAtUnixNs);
  return fixture.points.map((point) => {
    const tradeAt = BigInt(point.tradeAtUnixNs);
    if (tradeAt < 0n || (previous !== undefined && tradeAt <= previous) ||
        !/^\d+\.\d+$/.test(point.priceUsdPerUsdc) || Number(point.priceUsdPerUsdc) <= 0) {
      throw new Error('Market fixtures require strictly increasing trade times and positive decimal prices');
    }
    previous = tradeAt;
    return { ...point, dueMs: Number(tradeAt - origin) / 1_000_000 / speed };
  });
}

export async function runMarketClock(fixture, speed, apply, { now = () => performance.now(), sleep = setTimeout } = {}) {
  const plan = marketSchedule(fixture, speed);
  const start = now();
  for (const point of plan) {
    const remaining = start + point.dueMs - now();
    if (remaining > 0) await sleep(remaining);
    await apply(point);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/usdc-depeg-kraken-2023-03.json', import.meta.url), 'utf8'));
  const speed = Number(process.argv[2] ?? '3600');
  console.log(JSON.stringify({ fixture: fixture.id, mode: fixture.mode, speed, points: marketSchedule(fixture, speed) }, null, 2));
}
