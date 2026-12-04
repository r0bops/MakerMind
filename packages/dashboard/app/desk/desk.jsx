'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ACTION_LABELS, GUARDRAILS, VENUES, createDesk, economics, execute, halfWidthOf, payoffCurve, positionValue, runPass, summary,
} from '../../lib/desk-engine';

const MODES = {
  live: { short: 'Live', title: 'mNVDA / mUSD', sub: 'Live price · simulated fills', tag: 'LIVE' },
  depeg: { short: 'USDC depeg', title: 'USDC depeg', sub: '10–13 March 2023 · recorded data, simulated fills', tag: 'BACKTEST', venue: 'uniswap', chain: 'Ethereum · recorded pool', digits: 4 },
  hims: { short: 'HIMS squeeze', title: 'HIMS weekend squeeze', sub: '29 Aug – 1 Sep 2026 · recorded data, simulated fills', tag: 'BACKTEST', venue: 'robinhood', chain: 'Robinhood Chain · recorded pool', digits: 2 },
};
const AGENTS = [
  { id: 'Analyst', label: 'Analyst', role: 'reads the market, buys data', tone: 'analyst' },
  { id: 'Quant', label: 'Quant', role: 'scores every action against holding', tone: 'quant' },
  { id: 'Risk Officer', label: 'Risk Officer', role: 'checks the guardrail, can veto', tone: 'risk' },
  { id: 'Owner', label: 'You', role: 'approve, or let the guardrail approve', tone: 'owner' },
  { id: 'Executor', label: 'Executor', role: 'moves the capital', tone: 'executor' },
];
const TONE = Object.fromEntries(AGENTS.map(({ id, tone }) => [id, tone]));
const VENUE_COLOR = { saucerswap: '#7CFF6B', robinhood: '#CCFF00', uniswap: '#FF4FA3' };
const money = (value, digits = 0) => value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const pct = (value, digits = 1) => `${(value * 100).toFixed(digits)}%`;
const clock = (at) => new Date(at).toISOString().slice(11, 19);
const stamp = (at) => new Date(at).toISOString().slice(5, 16).replace('T', ' ');

// What each event says in the chat, and which arrow it lights.
function read(event) {
  const { type, payload, actor } = event;
  const say = (text, flow, extra = {}) => ({ text, flow, ...extra });
  if (type === 'signal') return say(`Hourly volatility ${payload.value}${payload.source === 'injected' ? ' — injected test reading' : payload.source === 'paid' ? ' — paid forecast' : ' — free estimate'}`,
    { from: 'Data', to: 'Analyst', kind: 'info', label: payload.value });
  if (type === 'payment.settled') return say(`Paid ${payload.amount} ${payload.asset} over x402 for the volatility forecast`, { from: 'Analyst', to: 'Data', kind: 'pay', label: `${payload.amount} ℏ` });
  if (type === 'proposal') return say(payload.task, { from: 'Analyst', to: 'Quant', kind: 'info' });
  if (type === 'score') { const best = payload.options.find(({ chosen }) => chosen) ?? payload.options[0];
    return say(`${best.label}: ${best.score >= 0 ? '+' : ''}${best.score.toFixed(2)} an hour against keeping. ${payload.options.length} actions scored.`, { from: 'Quant', to: 'Risk Officer', kind: 'info' }); }
  if (type === 'route') { const chosen = payload.routes.find(({ id }) => id === payload.chosen);
    return say(`Route: ${chosen.label.toLowerCase()} (${payload.routes.map(({ label, cost, blocked }) => `${label.split(' ')[0].toLowerCase()} ${blocked ? 'blocked' : cost.toFixed(2)}`).join(', ')})`, { from: 'Quant', to: 'Risk Officer', kind: 'info' }); }
  if (type === 'risk.verdict') return payload.status === 'VETO' ? say(`Veto: ${payload.action}. ${payload.reason}`, { from: 'Risk Officer', to: 'Analyst', kind: 'veto' }, { veto: true })
    : say(`Approved. ${payload.reason}`, { from: 'Risk Officer', to: 'Owner', kind: 'info' });
  if (type === 'approval.requested') return say(`Needs your approval: ${payload.action}`, { from: 'Risk Officer', to: 'Owner', kind: 'info' }, { ask: true });
  if (type === 'approval.auto') return say('Inside the guardrail. Approved automatically.', { from: 'Owner', to: 'Executor', kind: 'info' });
  if (type === 'approval.owner') return say(payload.approved ? 'Approved.' : 'Rejected.', payload.approved ? { from: 'Owner', to: 'Executor', kind: 'info' } : null);
  if (type === 'position.changed') return say(payload.change === 'reduce' ? `Withdrew ${payload.removed} from every venue to the vault` : payload.change === 'redeploy' ? 'Redeployed idle funds from the vault'
    : `${payload.venue}: range now ${payload.range[0].toFixed(2)} – ${payload.range[1].toFixed(2)}`, null, { capital: { venues: payload.venues, direction: payload.direction ?? 'range' } });
  if (type === 'venue.transfer') return say(`Bridge ${payload.status === 'IN_TRANSIT' ? 'sent' : 'delivered'}: ${payload.amount} mUSD, ${payload.venue}, via ${payload.via}`, null, { capital: { venues: payload.venues, direction: 'bridge' } });
  if (type === 'hedge.updated') return say(`Hedge settled. Stock share ${payload.beforePct}% → ${payload.afterPct}%. ${payload.route}.`, null, { capital: { venues: ['vault'], direction: 'hedge' } });
  return actor === 'Executor' || type.startsWith('agent.') ? null : say(payload.text ?? type, null);
}

function useSize() {
  const ref = useRef(null);
  const [size, setSize] = useState({ width: 600, height: 300 });
  useLayoutEffect(() => {
    if (!ref.current) return undefined;
    const observer = new ResizeObserver(([entry]) => setSize({ width: Math.max(200, entry.contentRect.width), height: Math.max(120, entry.contentRect.height) }));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}

function Chart({ lines, bands = [], markers = [], extent, format }) {
  const [ref, { width, height }] = useSize();
  const points = lines.flatMap(({ data }) => data);
  const xs = extent?.x ?? [Math.min(...points.map(([x]) => x)), Math.max(...points.map(([x]) => x))];
  const values = points.map(([, y]) => y).concat(bands.flatMap(({ lower, upper }) => [lower, upper]), extent?.y ?? []);
  let y0 = Math.min(...values), y1 = Math.max(...values);
  const pad = (y1 - y0 || 1) * 0.08; y0 -= pad; y1 += pad;
  const px = (x) => 6 + (x - xs[0]) / (xs[1] - xs[0] || 1) * (width - 62);
  const py = (y) => 8 + (1 - (y - y0) / (y1 - y0)) * (height - 16);
  return <div className="chart" ref={ref}>{points.length > 1 && <svg width={width} height={height}>
    {[0, 0.25, 0.5, 0.75, 1].map((step) => { const value = y0 + (y1 - y0) * step; return <g key={step}>
      <line x1="6" x2={width - 56} y1={py(value)} y2={py(value)} className="grid" /><text x={width - 50} y={py(value) + 3} className="axis">{format(value)}</text></g>; })}
    {bands.map((band, index) => { const left = px(Math.max(band.from, xs[0])), right = px(Math.min(band.to, xs[1])); if (right <= left) return null;
      return <g key={index}><rect x={left} width={right - left} y={py(band.upper)} height={Math.max(1, py(band.lower) - py(band.upper))} fill={band.color} opacity={band.opacity ?? 0.07} />
        <line x1={left} x2={right} y1={py(band.upper)} y2={py(band.upper)} stroke={band.color} strokeWidth="1.2" opacity=".85" />
        <line x1={left} x2={right} y1={py(band.lower)} y2={py(band.lower)} stroke={band.color} strokeWidth="1.2" opacity=".85" /></g>; })}
    {lines.map(({ id, data, color, width: stroke = 1.6, dash }) => <polyline key={id} fill="none" stroke={color} strokeWidth={stroke} strokeDasharray={dash} strokeLinejoin="round"
      points={data.map(([x, y]) => `${px(x).toFixed(1)},${py(y).toFixed(1)}`).join(' ')} />)}
    {markers.map((marker, index) => <g key={index} className="marker"><line x1={px(marker.x)} x2={px(marker.x)} y1="8" y2={height - 8} stroke={marker.color} />
      <text x={px(marker.x) + 4} y={14 + (index % 3) * 11} fill={marker.color}>{marker.label}</text></g>)}
    {lines[0]?.data.length > 0 && lines[0].dot !== false && <circle cx={px(lines[0].data.at(-1)[0])} cy={py(lines[0].data.at(-1)[1])} r="3.5" fill={lines[0].color} className="pulse" />}
  </svg>}</div>;
}

function Agents({ active, latest, flow, pending }) {
  const index = (id) => AGENTS.findIndex((agent) => agent.id === id);
  return <div className="agents">
    {AGENTS.map((agent, row) => {
      const down = flow && index(flow.from) === row && index(flow.to) === row + 1;
      const up = flow && flow.kind === 'veto' && row < index(flow.from) && row >= index(flow.to);
      const data = flow && (flow.from === 'Data' || flow.to === 'Data') && agent.id === 'Analyst';
      return <div key={agent.id} className={`agent ${agent.tone}${active === agent.id ? ' on' : ''}${pending && agent.id === 'Owner' ? ' waiting' : ''}`}>
        <span className="node">{agent.label[0]}</span>
        {row < AGENTS.length - 1 && <span className={'rail' + (down ? ' down' : '') + (up ? ' up' : '')}><i /></span>}
        <div><b>{agent.label}</b><small>{agent.role}</small><p>{latest[agent.id] ?? '—'}</p></div>
        {agent.id === 'Analyst' && <span className={'feed' + (data ? ` ${flow.kind}` : '')}>
          <em>{data ? (flow.kind === 'pay' ? `${flow.label} →` : `← ${flow.label}`) : 'x402'}</em><span className="wire"><i /></span><b>Data</b></span>}
      </div>;
    })}
  </div>;
}

function Capital({ venues, vault, total, capital, baseShare, band, note, hideMix }) {
  const acting = (id) => capital?.venues?.includes(id);
  return <div className="capital">
    <div className="venues">{venues.map((venue) => <div key={venue.id} className={`venue${acting(venue.id) ? ' acting' : ''}${venue.value < 1 ? ' empty' : ''}`} style={{ '--venue': VENUE_COLOR[venue.id] }}>
      <header><img src={venue.logo} alt="" /><div><b>{venue.name}</b><small>{venue.chain}</small></div></header>
      <strong>{money(venue.value)}</strong>
      <div className="share"><span style={{ width: pct(total > 0 ? venue.value / total : 0) }} /></div>
      <small>{venue.value < 1 ? (venue.idleNote ?? 'nothing deployed') : venue.range}</small>
      <span className={'pipe' + (acting(venue.id) && capital.direction !== 'range' ? ` ${capital.direction}` : '')}><i /></span>
    </div>)}</div>
    <div className={'vault' + (acting('vault') || ['toVault', 'fromVault'].includes(capital?.direction) ? ' acting' : '')}>
      <div><small>Vault · idle</small><strong>{money(vault)}</strong></div>
      {!hideMix && <div className="mix"><small>Stock-token share {pct(baseShare, 0)}</small><div className="band"><span style={{ left: pct(band[0], 0), width: pct(band[1] - band[0], 0) }} /><i style={{ left: pct(Math.min(1, baseShare)) }} /></div></div>}
      <div className="right"><small>Total</small><strong>{money(total)}</strong></div>
    </div>
    <p className="capital-note">{note}</p>
  </div>;
}

function Chat({ messages, chips, onSend, placeholder }) {
  const [text, setText] = useState('');
  const box = useRef(null);
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [messages.length]);
  const submit = (event) => { event.preventDefault(); if (text.trim()) { onSend(text.trim()); setText(''); } };
  return <section className="chat">
    <ol ref={box}>{messages.map((message) => <li key={message.id} className={(TONE[message.actor] ?? 'sys') + (message.veto ? ' veto' : '') + (message.ask ? ' ask' : '')}>
      <time>{message.time}</time><b>{message.actor === 'Owner' ? 'You' : message.actor}</b><span>{message.text}{message.test && <em> TEST</em>}</span></li>)}</ol>
    <form onSubmit={submit}>
      <div className="chips">{chips.map((chip) => <button type="button" key={chip.label} className={chip.tone ?? ''} onClick={() => onSend(chip.send ?? chip.label)}>{chip.label}</button>)}</div>
      <input value={text} onChange={(event) => setText(event.target.value)} placeholder={placeholder} aria-label="Message the desk" />
      <button type="submit" aria-label="Send">↵</button>
    </form>
  </section>;
}

// ---------------------------------------------------------------- live

const STEP_MS = 700, PASS_MS = 7000;
const DIAL_MIN = 0.0005, DIAL_MAX = 0.05;
const toDial = (vol) => Math.log(vol / DIAL_MIN) / Math.log(DIAL_MAX / DIAL_MIN) * 100;
const fromDial = (position) => DIAL_MIN * (DIAL_MAX / DIAL_MIN) ** (position / 100);

function useLive(enabled) {
  const [market, setMarket] = useState(null);
  const [desk, setDesk] = useState(null);
  const [shown, setShown] = useState(null);
  const [guardrail, setGuardrail] = useState({ ...GUARDRAILS.balanced });
  const [approval, setApproval] = useState({ mode: 'auto', ask: [] });
  const [running, setRunning] = useState(false);
  const [dial, setDial] = useState(null);
  const [messages, setMessages] = useState([{ id: 'hello', actor: 'Desk', time: '', text: 'Tell me the guardrail and how you want to approve, then press Start. Try: "conservative", "ask me before hedges", "max 30% per action", "inject 3% volatility".' }]);
  const [active, setActive] = useState(null);
  const [latest, setLatest] = useState({});
  const [flow, setFlow] = useState(null);
  const [capital, setCapital] = useState(null);
  const [history, setHistory] = useState([]);
  const [ticks, setTicks] = useState([]);
  const [markers, setMarkers] = useState([]);
  const [idle, setIdle] = useState(true);
  const queue = useRef([]);
  const state = useRef({});
  const flowShares = useRef(VENUES.map(({ flowShare }) => flowShare));
  state.current = { desk, market, guardrail, approval, dial };

  useEffect(() => {
    if (!enabled) return undefined;
    let stop = false;
    const load = async () => { try { const body = await (await fetch('/api/desk/market')).json();
      if (!stop && body.price) { setMarket(body); setTicks((current) => [...current, [Date.now(), body.price]].slice(-400)); } } catch { /* keep the last reading */ } };
    load();
    const timer = setInterval(load, 20_000);
    return () => { stop = true; clearInterval(timer); };
  }, [enabled]);
  useEffect(() => { if (market && !desk) { const fresh = createDesk({ price: market.price }); setDesk(fresh); setShown(fresh); setHistory([{ at: 0, desk: fresh }]); } }, [market, desk]);

  const say = useCallback((actor, text, extra = {}) => setMessages((current) => [...current, { id: `${Date.now()}-${current.length}`, actor, time: clock(Date.now()), text, ...extra }].slice(-120)), []);
  const push = useCallback((events, after) => { setIdle(false); queue.current.push(...events.map((event) => ({ event })), ...(after ? [{ after }] : [])); }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    const timer = setInterval(() => {
      const item = queue.current.shift();
      if (!item) { setActive(null); setFlow(null); setCapital(null); setIdle(true); return; }
      if (item.after) { setShown(item.after); setHistory((current) => [...current, { at: Date.now(), desk: item.after }].slice(-200)); return; }
      const { event } = item;
      const line = read(event);
      setActive(event.type === 'agent.completed' ? null : event.actor);
      if (!line) return;
      setLatest((current) => ({ ...current, [event.actor]: line.text }));
      setFlow(line.flow); setCapital(line.capital ?? null);
      say(event.actor, line.text, { veto: line.veto, ask: line.ask, test: event.payload.source === 'injected' || event.payload.injected });
      if (line.capital && event.type !== 'venue.transfer') setMarkers((current) => [...current, { x: Date.now(), label: event.payload.change ?? 'hedge', color: '#4ade80' }].slice(-8));
    }, STEP_MS);
    return () => clearInterval(timer);
  }, [enabled, say]);

  useEffect(() => {
    if (!enabled || !running) return undefined;
    const pass = () => {
      const now = state.current;
      if (!now.desk || !now.market || now.desk.pending || queue.current.length) return;
      const drift = flowShares.current.map((share) => Math.max(0.08, share + (Math.random() - 0.5) * 0.06));
      const sum = drift.reduce((total, share) => total + share, 0);
      flowShares.current = drift.map((share) => share / sum);
      const result = runPass(now.desk, { price: now.market.price, liveVol: now.market.hourlyVol, dialVol: now.dial, guardrail: now.guardrail, approval: now.approval,
        flowShares: flowShares.current, elapsedHours: PASS_MS / 3_600_000, at: Date.now() });
      setDesk(result.desk); push(result.events, result.desk);
    };
    pass();
    const timer = setInterval(pass, PASS_MS);
    return () => clearInterval(timer);
  }, [enabled, running, push]);

  const decide = (approved) => {
    const pending = desk?.pending; if (!pending) return;
    const events = [{ id: `${pending.id}:owner`, decisionId: pending.id, at: Date.now(), actor: 'Owner', type: 'approval.owner', payload: { approved, action: pending.label } }];
    const next = approved ? execute(desk, pending, { id: pending.id, at: Date.now(), events, injected: pending.injected }) : { ...desk, pending: null };
    setDesk(next); push(events, next);
  };

  // The chat box: guardrails, approvals and the volatility dial in plain words.
  const send = (raw) => {
    const text = raw.toLowerCase();
    const reply = (message) => say('Desk', message);
    const number = (pattern) => { const match = text.match(pattern); return match ? Number(match[1]) : null; };
    if (desk?.pending && /^(approve|yes|ok|go)/.test(text)) return decide(true);
    if (desk?.pending && /^(reject|no|deny)/.test(text)) return decide(false);
    say('Owner', raw);
    if (/^(start|run|go)\b/.test(text)) { setRunning(true); return reply('Desk started.'); }
    if (/^(pause|stop)\b/.test(text)) { setRunning(false); return reply('Desk paused. Nothing moves until you start it again.'); }
    const preset = Object.keys(GUARDRAILS).find((id) => text.includes(id));
    if (preset) { setGuardrail({ ...GUARDRAILS[preset] }); return reply(`Guardrail set to ${GUARDRAILS[preset].label}: stock share ${pct(GUARDRAILS[preset].baseBand[0], 0)}–${pct(GUARDRAILS[preset].baseBand[1], 0)}, at most ${pct(GUARDRAILS[preset].maxVenueShare, 0)} on one venue, at most ${pct(GUARDRAILS[preset].maxActionShare, 0)} in one action.`); }
    if (/(volatil|inject|vol\b|σ)/.test(text)) {
      const value = number(/(\d+(?:\.\d+)?)\s*%/);
      if (/live|real|reset|stop/.test(text) || value == null) { setDial(null); return reply('Back on the live volatility reading.'); }
      setDial(Math.min(DIAL_MAX, Math.max(DIAL_MIN, value / 100))); return reply(`Injecting a test reading of ${value}% hourly volatility. Everything it causes is tagged TEST.`);
    }
    if (/per action|one action|single action/.test(text) && number(/(\d+)\s*%/) != null) { const value = number(/(\d+)\s*%/) / 100; setGuardrail((current) => ({ ...current, label: 'Custom', maxActionShare: value })); return reply(`At most ${pct(value, 0)} of the position in one action.`); }
    if (/venue/.test(text) && number(/(\d+)\s*%/) != null) { const value = number(/(\d+)\s*%/) / 100; setGuardrail((current) => ({ ...current, label: 'Custom', maxVenueShare: value })); return reply(`At most ${pct(value, 0)} on any one venue.`); }
    if (/budget|hbar/.test(text) && number(/(\d+(?:\.\d+)?)/) != null) { const value = number(/(\d+(?:\.\d+)?)/); setGuardrail((current) => ({ ...current, label: 'Custom', dataBudget: value })); return reply(`Data budget set to ${value} HBAR.`); }
    const band = text.match(/(\d+)\s*(?:-|–|to)\s*(\d+)\s*%/);
    if (band) { setGuardrail((current) => ({ ...current, label: 'Custom', baseBand: [Number(band[1]) / 100, Number(band[2]) / 100] })); return reply(`Stock-token share kept between ${band[1]}% and ${band[2]}%.`); }
    if (/every|always ask|manual|each/.test(text)) { setApproval({ mode: 'manual', ask: [] }); return reply('I will ask you before every action.'); }
    if (/ask|confirm|approval for/.test(text)) {
      const words = { hedge: /hedg/, shift: /mov|bridge|venue|shift/, reduce: /withdraw|reduc|exit|pull/, resize: /resiz|widen|narrow|range/, recentre: /recent|recenter/, redeploy: /redeploy|deploy/ };
      const picked = Object.entries(words).filter(([, pattern]) => pattern.test(text)).map(([id]) => id);
      if (picked.length) { setApproval((current) => ({ mode: 'selected', ask: [...new Set([...(current.mode === 'selected' ? current.ask : []), ...picked])] }));
        return reply(`I will ask before: ${picked.map((id) => ACTION_LABELS[id].toLowerCase()).join(', ')}. Everything else inside the guardrail runs on its own.`); }
    }
    if (/auto/.test(text)) { setApproval({ mode: 'auto', ask: [] }); return reply('Auto-approve is on. Anything inside the guardrail runs without asking.'); }
    return reply('I did not catch that. Try "conservative", "auto-approve", "ask me before hedges", "max 30% per action", "inject 3% volatility" or "pause".');
  };

  if (!enabled || !market || !desk || !shown) return { ready: false, send, messages };
  const hourlyVol = dial ?? market.hourlyVol;
  const totals = summary(shown);
  const econ = economics(shown, hourlyVol);
  const now = Date.now();
  const from = now - 25 * 60_000;
  const price = [...market.closes.filter(([time]) => time >= from && time < (ticks[0]?.[0] ?? now)), ...ticks];
  const bands = history.flatMap((entry, index) => entry.desk.venues.filter((venue) => positionValue(venue.position, entry.desk.price) > 1).map((venue) => (
    { from: entry.at, to: history[index + 1]?.at ?? now + 60_000, lower: venue.position.lower, upper: venue.position.upper, color: VENUE_COLOR[venue.id] })));
  const pending = desk.pending && idle ? desk.pending : null;
  return {
    ready: true, send, messages, active, latest, flow, capital, pending, running, dial, hourlyVol, econ, market, shown,
    setDial, setRunning, decide,
    chart: { lines: [{ id: 'price', data: price, color: '#f5f5f5', width: 1.8 }], bands, markers: markers.filter(({ x }) => x >= from), extent: { x: [from, now + 60_000] }, format: (value) => value.toFixed(2) },
    venues: shown.venues.map((venue) => { const value = positionValue(venue.position, shown.price);
      return { ...venue, value, range: `±${pct(halfWidthOf(venue.position), 2)} · flow ${pct(venue.flowShare, 0)}` }; }),
    vault: totals.idle, total: totals.value, baseShare: totals.baseShare, band: guardrail.baseBand,
    note: `${guardrail.label} guardrail · ${approval.mode === 'auto' ? 'auto-approve' : approval.mode === 'manual' ? 'asks every time' : `asks before ${approval.ask.map((id) => ACTION_LABELS[id].toLowerCase()).join(', ')}`} · data ${desk.spent.toFixed(3)} / ${guardrail.dataBudget} ℏ · ${totals.value - totals.hold >= 0 ? '+' : ''}${money(totals.value - totals.hold, 2)} against holding`,
    chips: pending ? [{ label: 'Approve', tone: 'go' }, { label: 'Reject', tone: 'stop' }]
      : [{ label: running ? 'Pause' : 'Start', tone: running ? '' : 'go' }, { label: approval.mode === 'auto' ? 'Ask me before hedges' : 'Auto-approve' },
        { label: guardrail.label === 'Conservative' ? 'Balanced' : 'Conservative' }, dial == null ? { label: 'Inject 3% volatility' } : { label: 'Live volatility', send: 'volatility live' }],
  };
}

// ---------------------------------------------------------------- backtest

function useBacktest(mode) {
  const [run, setRun] = useState(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const enabled = mode !== 'live';
  useEffect(() => { if (!enabled) return; setRun(null); setIndex(0); setPlaying(false);
    fetch(`/backtests/${mode}.json`).then((response) => response.json()).then(setRun).catch(() => setRun(null)); }, [mode, enabled]);
  useEffect(() => {
    if (!enabled || !playing || !run) return undefined;
    const timer = setInterval(() => setIndex((current) => { if (current >= run.series.length - 1) { setPlaying(false); return current; } return Math.min(run.series.length - 1, current + speed); }), 50);
    return () => clearInterval(timer);
  }, [enabled, playing, run, speed]);

  const derived = useMemo(() => {
    if (!run || !MODES[mode].venue) return null;
    const proposals = new Map(), rows = [], steps = [];
    let deployed = 1, range = { lower: run.range.lower, upper: run.range.upper };
    steps.push({ at: run.series[0][0], deployed, range: { ...range } });
    for (const [order, event] of run.events.entries()) {
      const at = Date.parse(event.at);
      if (event.analyst) {
        proposals.set(event.analyst.id, event.analyst);
        rows.push({ id: `${order}a`, at, actor: 'Analyst', text: event.analyst.reason, flow: { from: 'Data', to: 'Analyst', kind: 'info', label: 'signal' } });
        rows.push({ id: `${order}r`, at: at + 1, actor: 'Risk Officer', veto: event.risk.verdict === 'VETO', text: `${event.risk.verdict === 'VETO' ? 'Veto' : 'Approved'}. ${event.risk.reason}`,
          flow: event.risk.verdict === 'VETO' ? { from: 'Risk Officer', to: 'Analyst', kind: 'veto' } : { from: 'Risk Officer', to: 'Owner', kind: 'info' } });
        continue;
      }
      const terms = proposals.get(event.id)?.terms ?? {};
      let text = `Filled at ${event.price.toFixed(4)}.`, label = 'fill', direction = 'range', venues = [MODES[mode].venue];
      if (terms.type === 'REDUCE') { deployed *= 1 - terms.reduceBps / 10_000; label = 'exit'; direction = 'toVault'; text = `Withdrew ${terms.reduceBps / 100}% of liquidity to the vault at ${event.price.toFixed(4)}. No trade.`; }
      if (terms.type === 'RECENTER') { deployed = terms.deployBps / 10_000; label = 're-enter'; direction = 'fromVault';
        range = { lower: event.price * (1 - terms.halfWidthBps / 10_000), upper: event.price * (1 + terms.halfWidthBps / 10_000) };
        text = `Opened a new range ±${terms.halfWidthBps / 100}% around ${event.price.toFixed(2)} with ${terms.deployBps / 100}% of funds.`; }
      if (terms.type === 'HEDGE') { label = 'hedge'; direction = 'hedge'; venues = ['vault']; text = `Hedge: sold ${money(event.tradedQuote)} at ${event.price.toFixed(4)} to hold ${terms.targetBaseBps / 100}% in the risky token. Cost ${event.swapCost.toFixed(2)}.`; }
      rows.push({ id: `${order}x`, at: at + 2, actor: 'Executor', text, label, capital: { venues, direction } });
      steps.push({ at, deployed, range: { ...range } });
    }
    return { rows, steps };
  }, [run, mode]);

  if (!enabled || !run || !derived) return { ready: false };
  const config = MODES[mode];
  const point = run.series[Math.min(index, run.series.length - 1)], now = point[0], end = run.series.at(-1)[0], start = run.series[0][0];
  const seen = run.series.slice(0, index + 1);
  const rows = derived.rows.filter(({ at }) => at <= now);
  const last = rows.at(-1);
  const fresh = last && now - last.at < (end - start) / 45;
  const step = derived.steps.filter(({ at }) => at <= now).at(-1);
  const done = index >= run.series.length - 1;
  const value = point[6];
  const bands = derived.steps.map((entry, order) => ({ from: entry.at, to: derived.steps[order + 1]?.at ?? end, lower: entry.range.lower, upper: entry.range.upper,
    color: VENUE_COLOR[config.venue], opacity: 0.05 + 0.17 * entry.deployed })).filter((band) => band.from <= now && band.opacity > 0.06).map((band) => ({ ...band, to: Math.min(band.to, now) }));
  const all = run.series.flatMap((row) => [row[1], row[2]]);
  const send = (raw) => { const text = raw.toLowerCase();
    if (/play|start|replay/.test(text)) { if (done) setIndex(0); setPlaying(true); } else if (/pause|stop/.test(text)) setPlaying(false);
    else if (/([124])\s*[×x]/.test(text)) setSpeed(Number(text.match(/([124])\s*[×x]/)[1])); };
  const result = run.strategies;
  return {
    ready: true, send, playing, index, setIndex: (next) => { setPlaying(false); setIndex(next); }, length: run.series.length, now,
    messages: [{ id: 'intro', actor: 'Desk', time: '', text: `${config.title}: ${run.market}. Four portfolios start with ${money(run.initialCapital)}. Press Play.` },
      ...rows.map((row) => ({ ...row, time: stamp(row.at) })),
      ...(done ? [{ id: 'result', actor: 'Desk', time: stamp(end), text: `Result, lowest point / final value. MakerMind ${money(result.makerMind.worst.value)} / ${money(result.makerMind.final.value)} · static LP ${money(result.static.worst.value)} / ${money(result.static.final.value)} · rule-based LP ${money(result.rule.worst.value)} / ${money(result.rule.final.value)} · hold ${money(result.hold.worst.value)} / ${money(result.hold.final.value)}.` }] : [])],
    active: fresh ? last.actor : null, flow: fresh ? last.flow ?? (last.actor === 'Executor' ? { from: 'Owner', to: 'Executor', kind: 'info' } : null) : null, capital: fresh ? last.capital ?? null : null,
    latest: { ...Object.fromEntries(AGENTS.map((agent) => [agent.id, rows.findLast(({ actor }) => actor === agent.id)?.text])),
      Quant: `MakerMind ${money(value)} · hold ${money(point[3])} · static LP ${money(point[4])} · rule-based ${money(point[5])}`, Owner: 'Auto-approve inside the guardrail (recorded run)' },
    chart: { lines: [{ id: 'pool', data: seen.map((row) => [row[0], row[2]]), color: '#f5f5f5', width: 1.8 }, { id: 'ref', data: seen.map((row) => [row[0], row[1]]), color: '#6b7280', width: 1, dot: false }],
      bands, markers: derived.rows.filter((row) => row.label && row.at <= now).map((row) => ({ x: row.at, label: row.label, color: '#4ade80' })),
      extent: { x: [start, end], y: [Math.min(...all), Math.max(...all)] }, format: (number) => number.toFixed(config.digits === 4 ? 3 : 1) },
    venues: VENUES.map((venue) => venue.id === config.venue ? { ...venue, chain: config.chain, value: value * step.deployed, range: `${step.range.lower.toFixed(config.digits)} – ${step.range.upper.toFixed(config.digits)}` }
      : { ...venue, value: 0, idleNote: 'not in this event' }),
    vault: value * (1 - step.deployed), total: value, baseShare: 0.5, band: [0.2, 0.8], hideMix: true,
    note: `${run.market} · price ${point[1].toFixed(config.digits)} · hold ${money(point[3])} · static LP ${money(point[4])} · rule-based LP ${money(point[5])}`,
    chips: [{ label: playing ? 'Pause' : done ? 'Replay' : 'Play', tone: playing ? '' : 'go' }, { label: '1×' }, { label: '2×' }, { label: '4×' }],
  };
}

// ---------------------------------------------------------------- screen

export default function Desk() {
  const [mode, setModeState] = useState('live');
  const [tab, setTab] = useState('price');
  useEffect(() => { const wanted = new URLSearchParams(window.location.search).get('mode'); if (MODES[wanted]) setModeState(wanted); }, []);
  const setMode = (next) => { setModeState(next); window.history.replaceState(null, '', next === 'live' ? '/desk' : `/desk?mode=${next}`); };
  const live = useLive(mode === 'live');
  const back = useBacktest(mode);
  const view = mode === 'live' ? live : back;
  const config = MODES[mode];
  const curve = mode === 'live' && live.ready && tab === 'payoff' ? payoffCurve(live.shown) : null;

  return <main className="desk">
    <header className="bar">
      <a href="/" className="logo" aria-label="MakerMind"><span><i /><i /><i /></span>MakerMind</a>
      <nav className="modes" aria-label="Mode">{Object.entries(MODES).map(([id, item]) => <button type="button" key={id} className={mode === id ? 'on' : ''} onClick={() => setMode(id)}>{item.short}</button>)}</nav>
      <div className="event"><span className={'tag ' + (mode === 'live' ? 'live' : 'back')}>{config.tag}</span><b>{config.title}</b><small>{config.sub}</small></div>
      {mode !== 'live' && back.ready && <div className="scrub"><input type="range" min="0" max={back.length - 1} value={back.index} onChange={(event) => back.setIndex(Number(event.target.value))} aria-label="Timeline" /><time>{stamp(back.now)} UTC</time></div>}
      {mode === 'live' && live.ready && <div className="scrub"><time>NVDA {live.market.price.toFixed(2)}</time></div>}
    </header>

    {!view.ready ? <p className="wait">{mode === 'live' ? 'Reading the live price…' : 'Loading the recorded run…'}</p> : <>
      <section className="stage">
        <div className="panel chart-panel">
          <div className="panel-head">
            {mode === 'live' ? <div className="tabs"><button type="button" className={tab === 'price' ? 'on' : ''} onClick={() => setTab('price')}>Price and ranges</button>
              <button type="button" className={tab === 'payoff' ? 'on' : ''} onClick={() => setTab('payoff')}>Payoff</button></div> : <div className="tabs"><button type="button" className="on">Price and range</button></div>}
            {mode === 'live' && <div className={'dial' + (live.dial != null ? ' test' : '')}>
              <span>fees <b>{money(live.econ.fees, 1)}</b>/h</span><span>expected loss <b className="loss">{money(live.econ.lvr, 1)}</b>/h</span>
              <label>σ <b>{pct(live.hourlyVol, 2)}</b>{live.dial != null && <em>TEST</em>}
                <span className="slider"><input type="range" min="0" max="100" step="0.5" value={toDial(live.hourlyVol)} onChange={(event) => live.setDial(fromDial(Number(event.target.value)))} aria-label="Inject hourly volatility" />
                  <i style={{ left: `${Math.min(100, Math.max(0, toDial(Math.max(live.econ.breakEven, DIAL_MIN))))}%` }} title={`Break-even ${pct(live.econ.breakEven, 2)}`} /></span></label>
              {live.dial != null && <button type="button" onClick={() => live.setDial(null)}>live</button>}
            </div>}
          </div>
          {curve ? <Chart lines={[{ id: 'desk', data: curve.map((row) => [row.price, row.desk]), color: '#4ade80', width: 2.2, dot: false }, { id: 'hold', data: curve.map((row) => [row.price, row.hold]), color: '#6b7280', dash: '4 4', dot: false }]}
            markers={[{ x: live.shown.price, label: 'now', color: '#f5f5f5' }]} format={(value) => money(value)} /> : <Chart {...view.chart} />}
          <p className="legend">{curve ? <><span><i style={{ background: '#4ade80' }} />the desk at each price</span><span><i style={{ background: '#6b7280' }} />holding the tokens</span><span>Providing liquidity is like selling an option: fees are the premium, movement is the cost.</span></>
            : <><span><i style={{ background: '#f5f5f5' }} />price</span>{VENUES.filter((venue) => mode === 'live' || venue.id === config.venue).map((venue) => <span key={venue.id}><i className="block" style={{ background: VENUE_COLOR[venue.id] }} />{venue.name} range</span>)}</>}</p>
        </div>
        <div className="side">
          <div className="panel"><Agents active={view.active} latest={view.latest} flow={view.flow} pending={view.pending} /></div>
          <div className="panel"><Capital venues={view.venues} vault={view.vault} total={view.total} capital={view.capital} baseShare={view.baseShare} band={view.band} note={view.note} hideMix={view.hideMix} /></div>
        </div>
      </section>
      <Chat messages={view.messages} chips={view.chips} onSend={view.send}
        placeholder={mode === 'live' ? (view.pending ? 'Approve or reject…' : 'Set a guardrail or an approval rule…') : 'play · pause · 2×'} />
    </>}
  </main>;
}
