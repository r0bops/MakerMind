import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parsePrice, positionAmounts, sqrtPriceFor } from './pool-price.mjs';

const USD_PRICE_SCALE = 100_000_000n;
const BPS = 10_000n;

function usdMicroValue([base, quote], price) {
  return base * price / USD_PRICE_SCALE + quote;
}

export function replayDepeg(points, policy) {
  const total = BigInt(policy.liquidity);
  const gas = BigInt(policy.assumedGasUsdPerExitMicro);
  const lower = parsePrice(policy.lowerPrice);
  const upper = parsePrice(policy.upperPrice);
  const bounds = [sqrtPriceFor(lower, true), sqrtPriceFor(upper, true)];
  const warnings = policy.warnings.map(({ atOrBelow, totalReductionBps }) => ({
    threshold: parsePrice(atOrBelow), reduceBps: BigInt(totalReductionBps),
  }));
  if (total <= 0n || gas < 0n || lower >= upper || points.length === 0 ||
      warnings.some(({ threshold, reduceBps }, i) => threshold <= lower || threshold >= upper ||
        reduceBps <= (warnings[i - 1]?.reduceBps ?? 0n) || reduceBps > BPS ||
        (i > 0 && threshold >= warnings[i - 1].threshold))) throw new Error('Invalid depeg replay policy');

  let remaining = total;
  let idle = [0n, 0n];
  let previousTime = 0n;
  let cost = 0n;
  const actions = [];
  const snapshots = [];
  const firstPrice = parsePrice(points[0].priceUsdPerUsdc);
  const held = positionAmounts(total, sqrtPriceFor(firstPrice, true), ...bounds);
  for (const point of points) {
    const time = BigInt(point.tradeAtUnixNs);
    if (time <= previousTime) throw new Error('Depeg replay points must be in timestamp order');
    previousTime = time;
    const price = parsePrice(point.priceUsdPerUsdc);
    const sqrtPrice = sqrtPriceFor(price, true);
    const inRange = price >= lower && price < upper;
    const warning = warnings.findLast(({ threshold }) => price <= threshold);
    const target = warning ? total - total * warning.reduceBps / BPS : total;
    if (inRange && target < remaining) {
      const removed = remaining - target;
      const released = positionAmounts(removed, sqrtPrice, ...bounds);
      idle = [idle[0] + released[0], idle[1] + released[1]];
      remaining = target;
      cost += gas;
      actions.push({ tradeId: point.tradeId, tradeAtUnixNs: point.tradeAtUnixNs, price: point.priceUsdPerUsdc,
        totalReductionBps: warning.reduceBps, removed, remaining, released });
    }

    const active = positionAmounts(remaining, sqrtPrice, ...bounds);
    const staticPosition = positionAmounts(total, sqrtPrice, ...bounds);
    const afterCost = usdMicroValue([idle[0] + active[0], idle[1] + active[1]], price) - cost;
    snapshots.push({ tradeId: point.tradeId, tradeAtUnixNs: point.tradeAtUnixNs, price: point.priceUsdPerUsdc, inRange,
      hold: usdMicroValue(held, price), staticPosition: usdMicroValue(staticPosition, price), warningPolicy: afterCost, cost });
  }
  return { mode: 'historical-price-simulation', held, policies: ['hold', 'static-position', 'warning-policy'], actions,
    firstBelowRange: snapshots.find((snapshot) => parsePrice(snapshot.price) < lower), end: snapshots.at(-1) };
}

export function depegFixture() {
  const read = (name) => JSON.parse(readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8'));
  const market = read('usdc-depeg-kraken-2023-03.json');
  const warning = read('usdc-depeg-warnings-2023-03.json');
  if (market.id !== warning.marketFixture) throw new Error('Depeg warnings belong to another market fixture');
  const points = market.points.concat(warning.points).sort((a, b) => a.tradeAtUnixNs.localeCompare(b.tradeAtUnixNs));
  return { points, policy: warning.policy };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { points, policy } = depegFixture();
  console.log(JSON.stringify(replayDepeg(points, policy), (_, v) => typeof v === 'bigint' ? v.toString() : v, 2));
}
