'use client';

import { Info } from '../brand';

// Two charts for the desk. Both say in words what they show.
const W = 560, H = 205, LEFT = 8, RIGHT = 150, TOP = 10, BOTTOM = 22;
const UP = '#3ddc97', DOWN = '#f26d85';
const plotRight = W - RIGHT;

/** Candles from price points. A candle is drawn only once its time slot has closed, so they arrive one at a time. */
function toCandles(points, bucketMs, [from, to]) {
  const candles = new Map();
  let previous = null;
  const lastTime = points.at(-1)?.[0] ?? 0;
  for (const [time, price] of points) {
    const slot = Math.floor(time / bucketMs);
    const candle = candles.get(slot);
    if (candle) { candle.high = Math.max(candle.high, price); candle.low = Math.min(candle.low, price); candle.close = price; }
    else candles.set(slot, { slot, open: previous ?? price, high: Math.max(price, previous ?? price), low: Math.min(price, previous ?? price), close: price });
    previous = price;
  }
  const first = Math.floor(from / bucketMs), last = Math.ceil(to / bucketMs);
  return { first, count: last - first, list: [...candles.values()].filter(({ slot }) => slot >= first && slot < last && (slot + 1) * bucketMs <= lastTime) };
}

export function PriceChart({ title, subtitle, points, bucketMs, domain, yDomain, ranges, markers = [], digits = 2, last, timeLabel }) {
  const { first, count, list } = toCandles(points, bucketMs, domain);
  const active = ranges.filter((range) => range.active);
  const values = (yDomain ?? list.flatMap(({ high, low }) => [high, low]).concat(last ?? [])).concat(active.flatMap(({ lower, upper }) => [lower, upper]));
  let low = Math.min(...values), high = Math.max(...values);
  if (!Number.isFinite(low)) { low = 0; high = 1; }
  const pad = (high - low || 1) * 0.08; low -= pad; high += pad;
  const slotWidth = (plotRight - LEFT) / count;
  const x = (slot) => LEFT + (slot - first + 0.5) * slotWidth;
  const xt = (time) => LEFT + Math.min(1, Math.max(0, (time / bucketMs - first) / count)) * (plotRight - LEFT);
  const y = (value) => TOP + (1 - (value - low) / (high - low)) * (H - TOP - BOTTOM);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((step) => low + (high - low) * step);

  return <figure className="chartcard">
    <figcaption><b>{title}</b><Info>{subtitle}</Info></figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
      {ticks.map((tick) => <g key={tick}><line x1={LEFT} x2={plotRight} y1={y(tick)} y2={y(tick)} className="grid" /><text x={plotRight + 6} y={y(tick) + 3} className="axis">{tick.toFixed(digits)}</text></g>)}
      {active.map((range) => <g key={range.id} className="range">
        <rect x={LEFT} width={plotRight - LEFT} y={y(range.upper)} height={Math.max(1, y(range.lower) - y(range.upper))} fill={range.color} opacity={0.05 + 0.05 * (range.weight ?? 1)} />
        <line x1={LEFT} x2={plotRight} y1={y(range.upper)} y2={y(range.upper)} stroke={range.color} strokeDasharray="3 4" opacity=".7" />
        <line x1={LEFT} x2={plotRight} y1={y(range.lower)} y2={y(range.lower)} stroke={range.color} strokeDasharray="3 4" opacity=".7" />
      </g>)}
      {list.map((candle) => { const color = candle.close >= candle.open ? UP : DOWN; const top = y(Math.max(candle.open, candle.close));
        return <g key={candle.slot} className="candle">
          <rect x={x(candle.slot) - 0.6} width="1.2" y={y(candle.high)} height={Math.max(1, y(candle.low) - y(candle.high))} fill={color} />
          <rect x={x(candle.slot) - slotWidth * 0.32} width={slotWidth * 0.64} y={top} height={Math.max(1.5, y(Math.min(candle.open, candle.close)) - top)} rx="1" fill={color} />
        </g>; })}
      {markers.map((marker, index) => <g key={`${marker.x}-${index}`} className="mark"><line x1={xt(marker.x)} x2={xt(marker.x)} y1={TOP} y2={H - BOTTOM} />
        <text x={xt(marker.x) + 4} y={TOP + 9 + (index % 3) * 11}>{marker.label}</text></g>)}
      {last != null && <g className="last"><line x1={LEFT} x2={plotRight} y1={y(last)} y2={y(last)} /><rect x={plotRight + 2} y={y(last) - 8} width="52" height="16" rx="3" /><text x={plotRight + 28} y={y(last) + 3.5} textAnchor="middle">{last.toFixed(digits)}</text></g>}
      {/* The ladder: each venue's active range as a bar against the same price axis. */}
      {active.map((range, index) => { const left = plotRight + 66 + index * 28; return <g key={range.id} className="ladder">
        <rect x={left} width="10" y={y(range.upper)} height={Math.max(2, y(range.lower) - y(range.upper))} rx="3" fill={range.color} />
        <text x={left + 5} y={H - 6} textAnchor="middle" fill={range.color}>{range.short}</text></g>; })}
      <text x={LEFT} y={H - 6} className="axis">{timeLabel(domain[0])}</text>
      <text x={plotRight} y={H - 6} textAnchor="end" className="axis">{timeLabel(domain[1])}</text>
    </svg>
    <p className="key">
      <span><i style={{ background: UP }} />price up</span><span><i style={{ background: DOWN }} />price down</span>
      {ranges.map((range) => <span key={range.id} className={range.active ? '' : 'off'}><i style={{ background: range.color }} />{range.name} {range.active ? range.note : 'no liquidity'}</span>)}
    </p>
  </figure>;
}

export function PayoffChart({ curve, price, lower, upper, breakEven, hourlyVol }) {
  const xs = [curve[0].price, curve.at(-1).price];
  const values = curve.flatMap((row) => [row.desk, row.hold]);
  let low = Math.min(...values), high = Math.max(...values);
  const pad = (high - low) * 0.08; low -= pad; high += pad;
  const right = W - 60;
  const x = (value) => LEFT + (value - xs[0]) / (xs[1] - xs[0]) * (right - LEFT);
  const y = (value) => TOP + (1 - (value - low) / (high - low)) * (H - TOP - BOTTOM);
  const path = (key) => curve.map((row, index) => `${index ? 'L' : 'M'}${x(row.price).toFixed(1)},${y(row[key]).toFixed(1)}`).join(' ');
  const gap = `${path('hold')} ${[...curve].reverse().map((row) => `L${x(row.price).toFixed(1)},${y(row.desk).toFixed(1)}`).join(' ')} Z`;
  const here = curve.reduce((best, row) => Math.abs(row.price - price) < Math.abs(best.price - price) ? row : best);
  const paying = hourlyVol <= breakEven;
  return <figure className="chartcard">
    <figcaption><b>Payoff: the desk against holding</b>
      <Info>Providing liquidity is like selling an option. Fees are the premium. The shaded gap is what a move costs against simply holding. Volatility {(hourlyVol * 100).toFixed(2)}% an hour is {paying ? 'below' : 'above'} break-even {(breakEven * 100).toFixed(2)}%, so fees {paying ? 'cover' : 'do not cover'} the expected cost.</Info>
      <em className={paying ? 'good' : 'bad'}>{paying ? 'Fees cover the risk' : 'Fees do not cover the risk'}</em></figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Payoff of the liquidity position against holding">
      {[0, 0.5, 1].map((step) => { const value = low + (high - low) * step; return <g key={step}><line x1={LEFT} x2={right} y1={y(value)} y2={y(value)} className="grid" />
        <text x={right + 6} y={y(value) + 3} className="axis">{Math.round(value).toLocaleString('en-US')}</text></g>; })}
      {upper > lower && <g className="zone"><rect x={x(Math.max(lower, xs[0]))} width={Math.max(0, x(Math.min(upper, xs[1])) - x(Math.max(lower, xs[0])))} y={TOP} height={H - TOP - BOTTOM} />
        <text x={(x(Math.max(lower, xs[0])) + x(Math.min(upper, xs[1]))) / 2} y={TOP + 12} textAnchor="middle">earning fees in here</text></g>}
      <path d={gap} className="gap" />
      <path d={path('hold')} className="hold" />
      <path d={path('desk')} className="deskline" />
      <g className="now"><line x1={x(price)} x2={x(price)} y1={TOP} y2={H - BOTTOM} /><circle cx={x(price)} cy={y(here.desk)} r="4" /><text x={x(price) + 6} y={H - BOTTOM - 6}>price now</text></g>
      {[xs[0], price, xs[1]].map((value, index) => <text key={index} x={x(value)} y={H - 6} textAnchor={index === 0 ? 'start' : index === 2 ? 'end' : 'middle'} className="axis">{value.toFixed(2)}</text>)}
    </svg>
    <p className="key"><span><i style={{ background: '#3ddc97' }} />the desk</span><span><i className="dashed" />holding</span><span><i style={{ background: '#f26d85', opacity: 0.5 }} />cost of a move</span></p>
  </figure>;
}
