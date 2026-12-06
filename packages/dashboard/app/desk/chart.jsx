'use client';

import { useState } from 'react';
import { Info } from '../brand';

// Two charts for the desk. Both say in words what they show.
const W = 560, BASE_H = 150, H = BASE_H, LEFT = 8, RIGHT = 74, TOP = 18, BOTTOM = 22;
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

export function PriceChart({ title, subtitle, points, bucketMs, domain, yDomain, ranges, markers = [], digits = 2, last, scenario, timeLabel, height }) {
  const H = height ?? BASE_H;
  const { first, count, list } = toCandles(points, bucketMs, domain);
  const active = ranges.filter((range) => range.active);
  const values = (yDomain ?? list.flatMap(({ high, low }) => [high, low]).concat(last ?? [])).concat(active.flatMap(({ lower, upper }) => [lower, upper]));
  if (scenario) values.push(...(scenario.path ?? [scenario.base, scenario.price]));
  let low = Math.min(...values), high = Math.max(...values);
  if (!Number.isFinite(low)) { low = 0; high = 1; }
  const pad = (high - low || 1) * 0.08; low -= pad; high += pad;
  const projectionWidth = scenario?.path ? 160 : 85;
  const historyRight = scenario ? plotRight - projectionWidth : plotRight;
  const slotWidth = (historyRight - LEFT) / count;
  const x = (slot) => LEFT + (slot - first + 0.5) * slotWidth;
  const xt = (time) => LEFT + Math.min(1, Math.max(0, (time / bucketMs - first) / count)) * (historyRight - LEFT);
  const y = (value) => TOP + (1 - (value - low) / (high - low)) * (H - TOP - BOTTOM);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((step) => low + (high - low) * step);

  const rangePrice = scenario?.price ?? last;
  return <figure className="chartcard">
    <figcaption><b>{title}</b><Info>{subtitle}</Info></figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
      <g aria-label="Price scale">{ticks.map((tick) => <g key={tick}><line x1={LEFT} x2={plotRight} y1={y(tick)} y2={y(tick)} className="grid" /><text x={plotRight + 6} y={y(tick) + 3} className="axis">{tick.toFixed(digits)}</text></g>)}</g>
      {active.length > 0 && <rect className="envelope" x={LEFT} width={plotRight - LEFT} y={y(Math.max(...active.map(({ upper }) => upper)))}
        height={Math.max(1, y(Math.min(...active.map(({ lower }) => lower))) - y(Math.max(...active.map(({ upper }) => upper))))} />}
      {active.map((range, index) => <g key={range.id} className="range">
        <line x1={LEFT} x2={plotRight} y1={y(range.upper) + index * 0.9} y2={y(range.upper) + index * 0.9} stroke={range.color} />
        <line x1={LEFT} x2={plotRight} y1={y(range.lower) - index * 0.9} y2={y(range.lower) - index * 0.9} stroke={range.color} />
      </g>)}
      {list.map((candle) => { const color = candle.close >= candle.open ? UP : DOWN; const top = y(Math.max(candle.open, candle.close));
        return <g key={candle.slot} className="candle">
          <rect x={x(candle.slot) - 0.6} width="1.2" y={y(candle.high)} height={Math.max(1, y(candle.low) - y(candle.high))} fill={color} />
          <rect x={x(candle.slot) - slotWidth * 0.32} width={slotWidth * 0.64} y={top} height={Math.max(1.5, y(Math.min(candle.open, candle.close)) - top)} rx="1" fill={color} />
        </g>; })}
      {markers.map((marker, index) => <g key={`${marker.x}-${index}`} className="mark"><line x1={xt(marker.x)} x2={xt(marker.x)} y1={TOP} y2={H - BOTTOM} />
        <text x={xt(marker.x) + 4} y={TOP + 9 + (index % 3) * 11}>{marker.label}</text></g>)}
      {last != null && <g className="last"><line x1={LEFT} x2={plotRight} y1={y(last)} y2={y(last)} /><rect x={plotRight + 2} y={y(last) - 8} width="52" height="16" rx="3" /><text x={plotRight + 28} y={y(last) + 3.5} textAnchor="middle">{last.toFixed(digits)}</text></g>}
      {scenario && <g aria-label="Simulated price level">
        <rect x={historyRight} y={TOP} width={plotRight - historyRight} height={H - TOP - BOTTOM} fill="#101114" />
        <line x1={historyRight} x2={historyRight} y1={TOP} y2={H - BOTTOM} stroke="#5f5141" />
        <circle cx={historyRight + 5} cy={y(scenario.base)} r="2.7" fill="#b9b3a9" />
        <polyline points={(scenario.path ?? [scenario.base, scenario.price]).map((p, i, path) => `${historyRight + 5 + i * (plotRight - historyRight - 10) / Math.max(1, path.length - 1)},${y(p)}`).join(' ')} fill="none" stroke="#efb66b" strokeWidth="2" strokeDasharray="4 3" />
        <circle cx={scenario.path?.length === 1 ? historyRight + 5 : plotRight - 5} cy={y(scenario.price)} r="3.5" fill="#efb66b" />
        <text x={plotRight - 4} y={H - 6} textAnchor="end" fill="#efb66b" fontSize="10">{scenario.label ?? `+${scenario.bps / 100}% shock`}</text>
        <text x={plotRight - 4} y={Math.max(TOP + 9, y(scenario.price) - 4)} textAnchor="end" fill="#efb66b" fontSize="9">Scenario {scenario.price.toFixed(digits)}</text>
      </g>}
      <text x={LEFT} y={H - 6} className="axis">{timeLabel(domain[0])}</text>
      <text x={historyRight} y={H - 6} textAnchor="end" className="axis">{timeLabel(domain[1])}</text>
    </svg>
    <ul className={'ranges' + (ranges.some((range) => range.quote !== undefined) ? ' quoted' : '')}>{ranges.some((range) => range.quote !== undefined) && <li className="head"><span>Venue</span><span>Range</span><span>Mainnet price</span><span>Width</span><span>Status</span></li>}{ranges.map((range) => { const inside = range.active && rangePrice >= range.lower && rangePrice <= range.upper;
      const span = Math.max(...ranges.filter((item) => item.active).map((item) => Math.max(Math.abs(item.upper / rangePrice - 1), Math.abs(item.lower / rangePrice - 1))), 0.001) * 1.25;
      const place = (value) => Math.min(100, Math.max(0, ((value / rangePrice - 1) / span + 1) * 50));
      return <li key={range.id} className={range.active ? '' : 'off'} style={{ '--venue': range.color }}>
        <span className="who">{range.logo && <img src={range.logo} alt="" />}{range.name}</span>
        <span className="track">{range.active && <i style={{ left: `${place(range.lower)}%`, width: `${Math.max(2, place(range.upper) - place(range.lower))}%` }} />}<b /></span>
        {range.quote !== undefined && <span className={'quote ' + (range.quote ? (range.quote.inSync ? 'in' : 'out') : '')} title={range.quote ? `${range.quote.label}. ${range.quote.liquidity == null ? '' : `${range.quote.volume24h == null ? '' : `24h volume $${Math.round(range.quote.volume24h).toLocaleString('en-US')}, `}liquidity $${Math.round(range.quote.liquidity).toLocaleString('en-US')}.`}` : 'No mainnet price'}>
          {range.quote ? <><b>{range.quote.price.toFixed(2)}</b>{range.quote.reference ? ' reference' : range.quote.gap == null ? ' · no reference' : ` ${range.quote.gap >= 0 ? '+' : ''}${(range.quote.gap * 100).toFixed(Math.abs(range.quote.gap) < 0.1 ? 2 : 0)}%`}{range.quote.thin ? ' · thin' : range.quote.stale ? ' · stale' : ''}</> : '—'}</span>}
        <span className="width">{range.active ? range.note : '—'}</span>
        <span className={'state ' + (range.active ? (range.quote && !range.quote.inSync ? 'out' : inside ? 'in' : 'out') : '')}>{!range.active ? 'no liquidity' : range.quote && !range.quote.inSync ? 'out of sync' : inside ? 'earning' : 'out of range'}</span>
      </li>; })}</ul>
  </figure>;
}

// The same position seen as an option on volatility: income per hour at each level of volatility.
// Fees are fixed; the expected loss grows with the square of volatility. Below break-even the
// position earns, above it the position pays.
function VolatilityPayoff({ fees, loss, hourlyVol, breakEven, height }) {
  const H = height ?? BASE_H;
  const k = hourlyVol > 0 ? loss / hourlyVol ** 2 : 0;
  const top = Math.max(0.03, breakEven * 2.4, hourlyVol * 1.25), right = W - 60;
  const net = (vol) => fees - k * vol ** 2;
  const lowest = Math.min(net(top), -fees * 0.4), highest = Math.max(fees * 1.15, 0.5);
  const x = (vol) => LEFT + vol / top * (right - LEFT);
  const y = (value) => TOP + (1 - (value - lowest) / (highest - lowest)) * (H - TOP - BOTTOM);
  const points = Array.from({ length: 81 }, (_, index) => top * index / 80);
  const line = points.map((vol, index) => `${index ? 'L' : 'M'}${x(vol).toFixed(1)},${y(net(vol)).toFixed(1)}`).join(' ');
  const area = (from, to) => { const part = points.filter((vol) => vol >= from && vol <= to); if (part.length < 2) return '';
    return `M${x(part[0]).toFixed(1)},${y(0).toFixed(1)} ${part.map((vol) => `L${x(vol).toFixed(1)},${y(net(vol)).toFixed(1)}`).join(' ')} L${x(part.at(-1)).toFixed(1)},${y(0).toFixed(1)} Z`; };
  return <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Income per hour against volatility">
    {[lowest, 0, highest].map((value) => <g key={value}><line x1={LEFT} x2={right} y1={y(value)} y2={y(value)} className={value === 0 ? 'zero' : 'grid'} />
      <text x={right + 6} y={y(value) + 3} className="axis">{value.toFixed(1)}/h</text></g>)}
    {k > 0 && <><path d={area(0, breakEven)} className="earn" /><path d={area(breakEven, top)} className="pay" /></>}
    <path d={line} className="deskline" />
    {k > 0 && breakEven < top && <g className="even"><line x1={x(breakEven)} x2={x(breakEven)} y1={TOP} y2={H - BOTTOM} /><text x={x(breakEven) + 5} y={TOP + 10}>break-even {(breakEven * 100).toFixed(2)}%</text></g>}
    <g className="now"><line x1={x(Math.min(hourlyVol, top))} x2={x(Math.min(hourlyVol, top))} y1={TOP} y2={H - BOTTOM} /><circle cx={x(Math.min(hourlyVol, top))} cy={y(net(Math.min(hourlyVol, top)))} r="4" />
      <text x={x(Math.min(hourlyVol, top)) + 6} y={H - BOTTOM - 6}>volatility now</text></g>
    {[0, top / 2, top].map((vol, index) => <text key={index} x={x(vol)} y={H - 6} textAnchor={index === 0 ? 'start' : index === 2 ? 'end' : 'middle'} className="axis">{(vol * 100).toFixed(1)}%</text>)}
  </svg>;
}

export function PayoffChart({ curve, price, lower, upper, breakEven, hourlyVol, fees = 0, loss = 0, height }) {
  const H = height ?? BASE_H;
  const [against, setAgainst] = useState('price');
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
    <figcaption><b>{against === 'price' ? 'Payoff against price' : 'Payoff against volatility'}</b>
      <Info>Providing liquidity is like selling an option. Fees are the premium. The shaded gap is what a move costs against simply holding. Volatility {(hourlyVol * 100).toFixed(2)}% an hour is {paying ? 'below' : 'above'} break-even {(breakEven * 100).toFixed(2)}%, so fees {paying ? 'cover' : 'do not cover'} the expected cost.</Info>
      <span className="toggle"><button type="button" className={against === 'price' ? 'on' : ''} onClick={(event) => { event.stopPropagation(); setAgainst('price'); }}>Price</button>
        <button type="button" className={against === 'vol' ? 'on' : ''} onClick={(event) => { event.stopPropagation(); setAgainst('vol'); }}>Volatility</button></span>
      <em className={paying ? 'good' : 'bad'}>{paying ? 'Earning' : 'Losing'}</em></figcaption>
    {against === 'vol' ? <><VolatilityPayoff fees={fees} loss={loss} hourlyVol={hourlyVol} breakEven={breakEven} height={height} />
      <p className="key"><span><i style={{ background: '#3ddc97' }} />earns</span><span><i style={{ background: '#f26d85' }} />pays</span></p></> : <>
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
    <p className="key"><span><i style={{ background: '#3ddc97' }} />the desk</span><span><i className="dashed" />holding</span><span><i style={{ background: '#f26d85', opacity: 0.5 }} />cost of a move</span></p></>}

  </figure>;
}
