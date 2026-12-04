'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ACTION_LABELS, APPROVAL_MODES, GUARDRAILS, createDesk, economics, execute, halfWidthOf, payoffCurve, positionValue, runPass, summary,
} from '../../lib/desk-engine';

const MODES = {
  live: { label: 'Live desk', tag: 'LIVE PRICE · SIMULATED FLOW AND FILLS' },
  depeg: { label: 'Backtest: USDC depeg, March 2023', tag: 'RECORDED DATA · SIMULATED FILLS' },
  hims: { label: 'Backtest: HIMS squeeze, August 2026', tag: 'RECORDED DATA · SIMULATED FILLS' },
};
const AGENTS = ['Analyst', 'Quant', 'Risk Officer', 'Owner', 'Executor'];
const money = (value, digits = 0) => value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const pct = (value, digits = 1) => `${(value * 100).toFixed(digits)}%`;
const clock = (at) => new Date(at).toISOString().slice(11, 19);
const stamp = (at) => new Date(at).toISOString().slice(5, 16).replace('T', ' ');

function describe(event) {
  const { type, payload } = event;
  if (type === 'agent.started') return payload.task;
  if (type === 'agent.completed') return null;
  if (type === 'signal') return `${payload.name}: ${payload.value} (${payload.source === 'injected' ? 'TEST READING from the dial' : payload.source === 'paid' ? 'paid forecast' : 'free estimate'})`;
  if (type === 'payment.settled') return `Paid ${payload.amount} ${payload.asset} over x402 for "${payload.resource}"`;
  if (type === 'proposal') return `Proposes: ${payload.task}`;
  if (type === 'score') return `Scored ${payload.options.length} actions. Best: ${payload.options[0].label} (${payload.options[0].score >= 0 ? '+' : ''}${payload.options[0].score.toFixed(2)} ${payload.unit})`;
  if (type === 'route') return `Route: ${payload.routes.find(({ id }) => id === payload.chosen).label}. ${payload.routes.map(({ label, cost, blocked }) => `${label} ${blocked ? 'blocked' : cost.toFixed(2)}`).join(' · ')}`;
  if (type === 'risk.verdict') return `${payload.status}: ${payload.action}. ${payload.reason}`;
  if (type === 'approval.requested') return `Waiting for the owner: ${payload.action}`;
  if (type === 'approval.auto') return `Approved automatically: ${payload.note}`;
  if (type === 'approval.owner') return `${payload.approved ? 'Approved' : 'Rejected'} by the owner: ${payload.action}`;
  if (type === 'position.changed') return payload.change === 'reduce' ? `Withdrew ${payload.removed} to the vault` : payload.change === 'redeploy' ? 'Redeployed idle funds from the vault'
    : `${payload.venue}: new range ${payload.range[0].toFixed(2)} to ${payload.range[1].toFixed(2)}`;
  if (type === 'venue.transfer') return `Bridge ${payload.status === 'IN_TRANSIT' ? 'sent' : 'delivered'}: ${payload.amount} ${payload.asset}, ${payload.venue} via ${payload.via}`;
  if (type === 'hedge.updated') return `Hedge settled. Stock-token share ${payload.beforePct}% → ${payload.afterPct}%. ${payload.route}`;
  if (type === 'execution.receipt') return `${payload.status}: ${payload.action}`;
  return payload.text ?? type;
}

function Lanes({ active, latest }) {
  return <div className="desk-lanes">{AGENTS.map((agent, index) => <div key={agent} className={'desk-lane' + (active === agent ? ' lit' : '')}>
    <strong>{agent}</strong><span>{latest[agent] ?? 'Idle'}</span>{index < AGENTS.length - 1 && <i aria-hidden="true">→</i>}
  </div>)}</div>;
}

function Log({ rows }) {
  const box = useRef(null);
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [rows.length]);
  return <ol className="desk-log" ref={box} aria-label="Decision log">
    {rows.length === 0 && <li className="quiet">Nothing yet.</li>}
    {rows.map((row) => <li key={row.id} className={(row.veto ? 'veto ' : '') + (row.injected ? 'injected' : '')}>
      <time>{row.time}</time><b>{row.actor}</b><span>{row.text}{row.injected && <em> TEST READING</em>}</span>
    </li>)}
  </ol>;
}

function Chart({ series, height = 150, bands = [], markers = [], cursor = null, extent = null, format = (value) => value.toFixed(2) }) {
  const width = 600;
  const points = series.flatMap(({ data }) => data);
  if (!points.length) return null;
  const xs = points.map(([x]) => x), ys = points.map(([, y]) => y).concat(bands.flatMap(({ from, to }) => [from, to]));
  const x0 = extent?.x[0] ?? Math.min(...xs), x1 = extent?.x[1] ?? Math.max(...xs);
  const y0 = Math.min(...ys, ...(extent?.y ?? [])), y1 = Math.max(...ys, ...(extent?.y ?? []));
  const px = (x) => 8 + (x - x0) / (x1 - x0 || 1) * (width - 16);
  const py = (y) => height - 14 - (y - y0) / (y1 - y0 || 1) * (height - 28);
  return <svg viewBox={`0 0 ${width} ${height}`} className="desk-chart" role="img" aria-label={series.map(({ name }) => name).join(', ')}>
    {bands.map(({ from, to, key }) => <rect key={key} x="8" width={width - 16} y={py(Math.max(from, to))} height={Math.max(2, Math.abs(py(from) - py(to)))} className="band" />)}
    {series.map(({ name, data, tone }) => <polyline key={name} className={'line ' + tone} fill="none" points={data.map(([x, y]) => `${px(x).toFixed(1)},${py(y).toFixed(1)}`).join(' ')} />)}
    {markers.map(({ x, label, tone }) => <g key={label + x}><line x1={px(x)} x2={px(x)} y1="6" y2={height - 12} className={'marker ' + (tone ?? '')} />
      <text x={px(x) + 3} y="13" className="marker-text">{label}</text></g>)}
    {cursor != null && <line x1={px(cursor)} x2={px(cursor)} y1="0" y2={height} className="cursor" />}
    <text x="8" y={height - 2} className="axis">{format(y0)}</text><text x={width - 8} y="10" textAnchor="end" className="axis">{format(y1)}</text>
  </svg>;
}

const Legend = ({ items }) => <p className="desk-legend">{items.map(([tone, text]) => <span key={text}><i className={tone} />{text}</span>)}</p>;

// ---------------------------------------------------------------- live desk

const STEP_MS = 650;      // one event revealed per step
const PASS_MS = 6500;     // one pass of the loop
const DIAL_MIN = 0.0005, DIAL_MAX = 0.05;
const toDial = (vol) => Math.log(vol / DIAL_MIN) / Math.log(DIAL_MAX / DIAL_MIN) * 100;
const fromDial = (position) => DIAL_MIN * (DIAL_MAX / DIAL_MIN) ** (position / 100);

function LiveDesk() {
  const [market, setMarket] = useState(null);
  const [desk, setDesk] = useState(null);
  const [shown, setShown] = useState(null);           // the desk as the viewer sees it, updated when the Executor's event appears
  const [guardrailId, setGuardrailId] = useState('balanced');
  const [approval, setApproval] = useState({ mode: 'auto', ask: ['hedge', 'shift'] });
  const [running, setRunning] = useState(false);
  const [dial, setDial] = useState(null);
  const [rows, setRows] = useState([]);
  const [active, setActive] = useState(null);
  const [latest, setLatest] = useState({});
  const [payments, setPayments] = useState([]);
  const [scores, setScores] = useState(null);
  const [route, setRoute] = useState(null);
  const queue = useRef([]);
  const state = useRef({});
  const flow = useRef([0.45, 0.35, 0.20]);
  state.current = { desk, market, guardrailId, approval, dial, running };

  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const body = await (await fetch('/api/desk/market')).json();
        if (!stop && body.price) setMarket(body);
      } catch { /* keep the last reading */ }
    };
    load();
    const timer = setInterval(load, 20_000);
    return () => { stop = true; clearInterval(timer); };
  }, []);

  useEffect(() => { if (market && !desk) { const fresh = createDesk({ price: market.price }); setDesk(fresh); setShown(fresh); } }, [market, desk]);

  const push = useCallback((events, after) => { queue.current.push(...events.map((event) => ({ event })), ...(after ? [{ after }] : [])); }, []);

  // Reveal queued events one at a time so each agent visibly takes its turn.
  useEffect(() => {
    const timer = setInterval(() => {
      const item = queue.current.shift();
      if (!item) { setActive(null); return; }
      if (item.after) { setShown(item.after); return; }
      const { event } = item;
      const text = describe(event);
      setActive(event.type === 'agent.completed' ? null : event.actor);
      if (!text) return;
      setLatest((current) => ({ ...current, [event.actor]: text }));
      setRows((current) => [...current, { id: event.id, time: clock(event.at), actor: event.actor, text, veto: event.payload.status === 'VETO',
        injected: event.payload.source === 'injected' || event.payload.injected }].slice(-80));
      if (event.type === 'payment.settled') setPayments((current) => [...current, event].slice(-6));
      if (event.type === 'score') setScores(event.payload);
      if (event.type === 'route') setRoute(event.payload);
    }, STEP_MS);
    return () => clearInterval(timer);
  }, []);

  // The loop itself.
  useEffect(() => {
    if (!running) return undefined;
    const pass = () => {
      const now = state.current;
      if (!now.desk || !now.market || now.desk.pending || queue.current.length) return;
      // Simulated order flow drifts between venues.
      const drift = flow.current.map((share) => Math.max(0.08, share + (Math.random() - 0.5) * 0.06));
      const total = drift.reduce((sum, share) => sum + share, 0);
      flow.current = drift.map((share) => share / total);
      const result = runPass(now.desk, { price: now.market.price, liveVol: now.market.hourlyVol, dialVol: now.dial, guardrail: GUARDRAILS[now.guardrailId],
        approval: now.approval, flowShares: flow.current, elapsedHours: PASS_MS / 3_600_000, at: Date.now() });
      setDesk(result.desk);
      push(result.events, result.desk);
    };
    pass();
    const timer = setInterval(pass, PASS_MS);
    return () => clearInterval(timer);
  }, [running, push]);

  const decide = (approved) => {
    const pending = desk.pending;
    const events = [{ id: `${pending.id}:owner`, decisionId: pending.id, at: Date.now(), actor: 'Owner', type: 'approval.owner', payload: { approved, action: pending.label } }];
    const next = approved ? execute(desk, pending, { id: pending.id, at: Date.now(), events, injected: pending.injected }) : { ...desk, pending: null };
    setDesk(next); push(events, next);
  };

  if (!market || !desk || !shown) return <p className="desk-wait">Reading the live price…</p>;

  const guardrail = GUARDRAILS[guardrailId];
  const hourlyVol = dial ?? market.hourlyVol;
  const totals = summary(shown);
  const econ = economics(shown, hourlyVol);
  const curve = payoffCurve(shown);
  const largest = Math.max(econ.fees, econ.lvr, 0.01);
  const position = shown.venues[0].position;

  return <>
    <section className="card desk-setup" aria-label="Desk setup">
      <label>Position<select defaultValue="nvda"><option value="nvda">mNVDA / mUSD · {money(desk.capital)} mUSD</option></select></label>
      <label>Guardrail<select value={guardrailId} onChange={(event) => setGuardrailId(event.target.value)}>
        {Object.entries(GUARDRAILS).map(([id, item]) => <option key={id} value={id}>{item.label}</option>)}</select></label>
      <label>Approvals<select value={approval.mode} onChange={(event) => setApproval({ ...approval, mode: event.target.value })}>
        {Object.entries(APPROVAL_MODES).map(([id, text]) => <option key={id} value={id}>{text}</option>)}</select></label>
      <button type="button" className={'button ' + (running ? 'secondary' : 'primary')} onClick={() => setRunning(!running)}>{running ? 'Pause' : 'Start'}</button>
      <p className="desk-limits">Stock-token share {pct(guardrail.baseBand[0], 0)}–{pct(guardrail.baseBand[1], 0)} · at most {pct(guardrail.maxVenueShare, 0)} on one venue ·
        at most {pct(guardrail.maxActionShare, 0)} in one action · data budget {guardrail.dataBudget} HBAR</p>
      {approval.mode === 'selected' && <fieldset className="desk-ask"><legend>Ask me before</legend>
        {Object.entries(ACTION_LABELS).map(([id, text]) => <label key={id}><input type="checkbox" checked={approval.ask.includes(id)}
          onChange={() => setApproval({ ...approval, ask: approval.ask.includes(id) ? approval.ask.filter((item) => item !== id) : [...approval.ask, id] })} />{text}</label>)}
      </fieldset>}
    </section>

    {desk.pending && queue.current.length === 0 && <section className="card desk-pending" role="alert">
      <div><h2>Your approval is needed</h2><p>{desk.pending.label}</p></div>
      <div><button type="button" className="button primary" onClick={() => decide(true)}>Approve</button>
        <button type="button" className="button secondary" onClick={() => decide(false)}>Reject</button></div>
    </section>}

    <section className="card desk-agents" aria-label="Agents">
      <div className="section-head"><div><h2>Agents</h2><p>The one working is lit</p></div>
        <span className="tag">NVDA {market.price.toFixed(2)} · {stamp(market.at)} UTC{market.stale ? ' · stale' : ''}</span></div>
      <Lanes active={active} latest={latest} />
    </section>

    <div className="desk-grid">
      <section className="card" aria-label="Venues">
        <div className="section-head"><div><h2>Venues</h2><p>Share of deployed liquidity, range and order flow</p></div><span className="tag">Simulated fills</span></div>
        <div className="desk-venues">{shown.venues.map((venue) => {
          const value = positionValue(venue.position, shown.price);
          const width = halfWidthOf(venue.position);
          const span = 0.08, left = (value > 1 ? Math.max(0, (venue.position.lower / shown.price - 1 + span) / (2 * span)) : 0.5) * 100;
          const right = (value > 1 ? Math.min(1, (venue.position.upper / shown.price - 1 + span) / (2 * span)) : 0.5) * 100;
          return <article key={venue.id} className="desk-venue">
            <h3>{venue.name}<small>{venue.chain}</small></h3>
            <strong>{money(value)}<small> mUSD · {totals.deployed > 1 ? pct(value / totals.deployed, 0) : '0%'}</small></strong>
            <div className="range-track" aria-label={`Range plus or minus ${pct(width, 2)}`}><span style={{ left: `${left}%`, width: `${Math.max(1, right - left)}%` }} /><i /></div>
            <p>{value > 1 ? `±${pct(width, 2)} · ${venue.position.lower.toFixed(2)} to ${venue.position.upper.toFixed(2)}` : 'No liquidity deployed'}</p>
            <p>Order flow {pct(venue.flowShare, 0)}</p>
            <p>{venue.evidence ? <a href={venue.evidence.url} target="_blank" rel="noreferrer">{venue.evidence.label}</a> : 'No testnet position yet'}</p>
          </article>;
        })}</div>
        <div className="desk-vault"><div><span>In the vault, idle</span><strong>{money(totals.idle)} mUSD</strong></div>
          <div><span>Stock-token share</span><strong>{pct(totals.baseShare)}</strong>
            <div className="band-gauge"><span style={{ left: pct(guardrail.baseBand[0], 0), width: pct(guardrail.baseBand[1] - guardrail.baseBand[0], 0) }} /><i style={{ left: pct(totals.baseShare) }} /></div></div>
          <div><span>Against holding</span><strong>{totals.value - totals.hold >= 0 ? '+' : ''}{money(totals.value - totals.hold, 2)}</strong></div></div>
      </section>

      <section className="card" aria-label="Decision log">
        <div className="section-head"><div><h2>Data bought</h2><p>Paid per reading over x402</p></div>
          <span className="tag">{desk.spent.toFixed(3)} of {guardrail.dataBudget} HBAR</span></div>
        <div className="spend-meter"><span style={{ width: pct(Math.min(1, desk.spent / guardrail.dataBudget)) }} /></div>
        <ul className="desk-payments">{payments.length === 0 && <li className="quiet">No purchases yet.</li>}
          {payments.map((event) => <li key={event.id}><span>{event.payload.resource}</span><b>{event.payload.amount} {event.payload.asset}</b></li>)}</ul>
        <div className="section-head log-head"><div><h2>Decision log</h2><p>Every step, with the agent that took it</p></div></div>
        <Log rows={rows} />
      </section>
    </div>

    <div className="desk-grid">
      <section className="card" aria-label="Why the desk acts">
        <div className="section-head"><div><h2>Why it acts</h2><p>Providing liquidity is like selling an option: fees are the premium, movement is the cost</p></div></div>
        <Chart height={170} series={[{ name: 'Holding the tokens', tone: 'hold', data: curve.map(({ price, hold }) => [price, hold]) },
          { name: 'The liquidity position', tone: 'mm', data: curve.map(({ price, desk: value }) => [price, value]) }]}
          markers={[{ x: shown.price, label: 'now' }, ...(positionValue(position, shown.price) > 1 ? [{ x: position.lower, label: 'range', tone: 'soft' }, { x: position.upper, label: '', tone: 'soft' }] : [])]}
          format={(value) => money(value)} />
        <Legend items={[['hold', 'Holding the tokens'], ['mm', 'The desk, at each price']]} />
        <div className="desk-bars">
          <div><span>Fees earned per hour</span><div className="bar"><span className="fee" style={{ width: pct(econ.fees / largest) }} /></div><b>{money(econ.fees, 2)}</b></div>
          <div><span>Expected loss per hour</span><div className="bar"><span className="loss" style={{ width: pct(econ.lvr / largest) }} /></div><b>{money(econ.lvr, 2)}</b></div>
        </div>
        <div className={'desk-dial' + (dial != null ? ' on' : '')}>
          <label htmlFor="dial">Hourly volatility <strong>{pct(hourlyVol, 2)}</strong>{dial != null && <em> TEST READING</em>}</label>
          <div className="dial-track"><input id="dial" type="range" min="0" max="100" step="0.5" value={toDial(hourlyVol)}
            onChange={(event) => setDial(fromDial(Number(event.target.value)))} />
            <i style={{ left: `${Math.min(100, Math.max(0, toDial(Math.max(econ.breakEven, DIAL_MIN))))}%` }} title="Break-even volatility" /></div>
          <p>Break-even {pct(econ.breakEven, 2)}. Above it, movement costs more than fees earn.
            {dial != null ? <button type="button" className="link" onClick={() => setDial(null)}>Return to the live reading ({pct(market.hourlyVol, 2)})</button>
              : ' Drag to inject a test reading.'}</p>
        </div>
      </section>

      <section className="card" aria-label="Scores">
        <div className="section-head"><div><h2>What the Quant scored</h2><p>Expected gain {scores?.unit ?? 'per hour against keeping'}</p></div></div>
        {scores ? <table className="desk-table"><tbody>{scores.options.map((option) => <tr key={option.label} className={option.chosen ? 'chosen' : ''}>
          <td>{option.label}</td><td>{option.score >= 0 ? '+' : ''}{option.score.toFixed(2)}</td></tr>)}</tbody></table> : <p className="quiet">Start the desk to see scores.</p>}
        <div className="section-head log-head"><div><h2>Order book or pool</h2><p>Cost of the last hedge by each route, in mUSD</p></div></div>
        {route ? <table className="desk-table"><tbody>{route.routes.map((item) => <tr key={item.id} className={item.id === route.chosen ? 'chosen' : item.blocked ? 'blocked' : ''}>
          <td>{item.label}<small>{item.blocked ?? item.note}</small></td><td>{item.cost.toFixed(2)}</td></tr>)}</tbody></table>
          : <p className="quiet">Shown when the desk hedges. Low volatility favours a resting order; high volatility favours trading at once.</p>}
      </section>
    </div>
  </>;
}

// ---------------------------------------------------------------- backtests

function timeline(run) {
  // Deployed share and log rows, derived from the engine's proposals and fills.
  const proposals = new Map();
  const rows = [], steps = [];
  let deployed = 1, range = { lower: run.range.lower, upper: run.range.upper };
  for (const [index, event] of run.events.entries()) {
    const at = Date.parse(event.at);
    if (event.analyst) {
      proposals.set(event.analyst.id, event.analyst);
      rows.push({ id: `${index}a`, at, actor: 'Analyst', text: `Proposes: ${event.analyst.reason}` });
      rows.push({ id: `${index}r`, at, actor: 'Risk Officer', veto: event.risk.verdict === 'VETO', text: `${event.risk.verdict}: ${event.risk.reason}` });
      continue;
    }
    const terms = proposals.get(event.id)?.terms ?? {};
    let text = `Filled at ${event.price.toFixed(4)}.`;
    if (terms.type === 'REDUCE') { deployed *= 1 - terms.reduceBps / 10_000; text = `Withdrew ${terms.reduceBps / 100}% of liquidity to the vault at ${event.price.toFixed(4)}. No trade.`; }
    if (terms.type === 'RECENTER') { deployed = terms.deployBps / 10_000; range = { lower: event.price * (1 - terms.halfWidthBps / 10_000), upper: event.price * (1 + terms.halfWidthBps / 10_000) };
      text = `Opened a new range ±${terms.halfWidthBps / 100}% around ${event.price.toFixed(2)} with ${terms.deployBps / 100}% of funds.`; }
    if (terms.type === 'HEDGE') text = `Hedge: sold ${money(event.tradedQuote)} of the risky token at ${event.price.toFixed(4)} to hold ${terms.targetBaseBps / 100}%. Cost ${event.swapCost.toFixed(2)}.`;
    rows.push({ id: `${index}x`, at, actor: 'Executor', text });
    steps.push({ at, deployed, range: { ...range }, label: terms.type === 'REDUCE' ? 'exit' : terms.type === 'HEDGE' ? 'hedge' : 're-enter' });
  }
  return { rows, steps };
}

function BacktestDesk({ mode }) {
  const [run, setRun] = useState(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);

  useEffect(() => { setRun(null); setIndex(0); setPlaying(false);
    fetch(`/backtests/${mode}.json`).then((response) => response.json()).then(setRun).catch(() => setRun({ error: true })); }, [mode]);
  useEffect(() => {
    if (!playing || !run?.series) return undefined;
    const timer = setInterval(() => setIndex((current) => { if (current >= run.series.length - 1) { setPlaying(false); return current; } return Math.min(run.series.length - 1, current + speed); }), 45);
    return () => clearInterval(timer);
  }, [playing, run, speed]);
  const derived = useMemo(() => run?.series ? timeline(run) : null, [run]);

  if (!run) return <p className="desk-wait">Loading the recorded run…</p>;
  if (run.error) return <p className="desk-wait">The recorded run is missing. Run scripts/build-backtests.mjs.</p>;

  const point = run.series[index], now = point[0];
  const seen = run.series.slice(0, index + 1);
  const column = (data, at) => data.map((row) => [row[0], row[at]]);
  const step = derived.steps.filter(({ at }) => at <= now).at(-1) ?? { deployed: 1, range: run.range };
  const rows = derived.rows.filter(({ at }) => at <= now).map((row) => ({ ...row, time: stamp(row.at) }));
  const last = rows.at(-1);
  const recent = last && now - last.at < (run.series.at(-1)[0] - run.series[0][0]) / 40;
  const latest = Object.fromEntries(AGENTS.map((agent) => [agent, rows.findLast(({ actor }) => actor === agent)?.text]));
  const names = { hold: 'Hold', static: 'Static LP', rule: 'Rule-based LP', makerMind: 'MakerMind' };
  const done = index >= run.series.length - 1;
  const worst = (at, key) => done ? run.strategies[key].worst.value : Math.min(...seen.map((row) => row[at]));
  const span = (columns) => { const values = run.series.flatMap((row) => columns.map((at) => row[at])); return [Math.min(...values), Math.max(...values)]; };
  const xSpan = [run.series[0][0], run.series.at(-1)[0]];
  const stable = mode === 'depeg';

  return <>
    <section className="card desk-setup" aria-label="Playback">
      <button type="button" className="button primary" onClick={() => { if (index >= run.series.length - 1) setIndex(0); setPlaying(!playing); }}>{playing ? 'Pause' : index >= run.series.length - 1 ? 'Replay' : 'Play'}</button>
      <label>Speed<select value={speed} onChange={(event) => setSpeed(Number(event.target.value))}><option value="1">1×</option><option value="2">2×</option><option value="4">4×</option></select></label>
      <input className="scrub" type="range" min="0" max={run.series.length - 1} value={index} onChange={(event) => { setPlaying(false); setIndex(Number(event.target.value)); }} aria-label="Timeline" />
      <strong className="desk-now">{stamp(now)} UTC</strong>
      <p className="desk-limits">{run.market} · starting value {money(run.initialCapital)} · decisions from {run.source.toLowerCase()}</p>
    </section>

    <section className="card desk-agents" aria-label="Agents">
      <div className="section-head"><div><h2>Agents</h2><p>The one working is lit</p></div><span className="tag">Price {point[1].toFixed(stable ? 4 : 2)}</span></div>
      <Lanes active={recent ? last.actor : null} latest={latest} />
    </section>

    <div className="desk-grid">
      <section className="card" aria-label="Market and position">
        <div className="section-head"><div><h2>Price and range</h2><p>{stable ? 'USDC in US dollars. The shaded band is the position’s range.' : 'HIMS token in dollars. The shaded band is the position’s range.'}</p></div></div>
        <Chart height={190} series={[{ name: 'Reference price', tone: 'hold', data: column(seen, 1) }, { name: 'Pool price', tone: 'mm', data: column(seen, 2) }]}
          bands={step.deployed > 0 ? [{ key: 'range', from: step.range.lower, to: step.range.upper }] : []}
          extent={{ x: xSpan, y: span([1, 2]) }}
          markers={derived.steps.filter(({ at }) => at <= now).map(({ at, label }) => ({ x: at, label }))} format={(value) => value.toFixed(stable ? 3 : 1)} />
        <Legend items={[['hold', 'Reference price'], ['mm', 'Pool price']]} />
        <div className="desk-vault">
          <div><span>Deployed in the pool</span><strong>{pct(step.deployed, 0)}</strong><div className="spend-meter"><span style={{ width: pct(step.deployed, 0) }} /></div></div>
          <div><span>In the vault, idle</span><strong>{pct(1 - step.deployed, 0)}</strong><div className="spend-meter vault"><span style={{ width: pct(1 - step.deployed, 0) }} /></div></div>
          <div><span>MakerMind value</span><strong>{money(point[6])}</strong></div>
        </div>
      </section>

      <section className="card" aria-label="Decision log">
        <div className="section-head"><div><h2>Decision log</h2><p>Every step, with the agent that took it</p></div></div>
        <Log rows={rows} />
      </section>
    </div>

    <div className="desk-grid">
      <section className="card" aria-label="Portfolio values">
        <div className="section-head"><div><h2>Four ways to hold the same money</h2><p>Value over time, after modelled costs</p></div></div>
        <Chart height={190} series={[{ name: 'Hold', tone: 'hold', data: column(seen, 3) }, { name: 'Static LP', tone: 'static', data: column(seen, 4) },
          { name: 'Rule-based LP', tone: 'rule', data: column(seen, 5) }, { name: 'MakerMind', tone: 'mm', data: column(seen, 6) }]} extent={{ x: xSpan, y: span([3, 4, 5, 6]) }} format={(value) => money(value)} />
        <Legend items={[['hold', 'Hold'], ['static', 'Static LP'], ['rule', 'Rule-based LP'], ['mm', 'MakerMind']]} />
      </section>
      <section className="card" aria-label="Results">
        <div className="section-head"><div><h2>{done ? 'Result' : 'Result so far'}</h2><p>Lowest point and current value</p></div></div>
        <table className="desk-table results"><thead><tr><th>Portfolio</th><th>Lowest</th><th>Now</th></tr></thead>
          <tbody>{Object.keys(names).map((key, offset) => <tr key={key} className={key === 'makerMind' ? 'chosen' : ''}>
            <td>{names[key]}</td><td>{money(worst(3 + offset, key))}</td><td>{money(done ? run.strategies[key].final.value : point[3 + offset])}</td></tr>)}</tbody></table>
        <p className="quiet">Fees are modelled from an assumed share of recorded pool volume. Fills are simulated.{stable ? ' The peg recovered, so the comparison that matters here is the lowest point.' : ''}</p>
      </section>
    </div>
  </>;
}

export default function Desk() {
  const [mode, setModeState] = useState('live');
  // The mode is kept in the address so a recording can open straight into a backtest.
  useEffect(() => { const wanted = new URLSearchParams(window.location.search).get('mode'); if (MODES[wanted]) setModeState(wanted); }, []);
  const setMode = (next) => { setModeState(next); window.history.replaceState(null, '', next === 'live' ? '/desk' : `/desk?mode=${next}`); };
  return <main>
    <header className="topbar"><div className="shell topbar-inner">
      <a href="/desk" className="brand" aria-label="MakerMind desk"><span className="brand-mark" aria-hidden="true"><i /><i /><i /></span> MakerMind</a>
      <nav className="navigation" aria-label="Desk">
        <label className="mode-picker">Mode<select value={mode} onChange={(event) => setMode(event.target.value)}>
          {Object.entries(MODES).map(([id, item]) => <option key={id} value={id}>{item.label}</option>)}</select></label>
        <a href="/">Vault and receipts</a>
      </nav>
      <div className="top-actions"><span className={'mode-tag ' + (mode === 'live' ? 'live' : 'recorded')}>{MODES[mode].tag}</span></div>
    </div></header>
    <div className="shell desk">{mode === 'live' ? <LiveDesk /> : <BacktestDesk mode={mode} />}</div>
  </main>;
}
