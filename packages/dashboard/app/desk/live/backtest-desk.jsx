'use client';

// A recorded market event replayed on the desk: the price plays, the Analyst buys data from outside agents over x402,
// the agents decide, and a pop-up gives the result. Prices are recorded; fills and payments are simulated.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Scene, { VENUE_COLOR } from '../scene';
import { PriceChart } from '../chart';
import { Logo, PoweredByHedera, fonts } from '../../brand';
import { VENUES } from '../../../lib/desk-engine';
import { AGENTS, Chat, Modes, REPORT, Report, money, pct } from './live-desk';

const stamp = (at) => new Date(at).toISOString().slice(5, 16).replace('T', ' ');
const lossOf = (strategy, start) => (1 - strategy.worst.value / start) * 100;
const SIGNAL_PRICE = 0.005;

// For each kind of decision, the outside agent whose data the Analyst used, and what it sold.
const EVENTS = {
  depeg: {
    title: 'USDC depeg', sub: '10–13 March 2023', asset: 'USDC', venue: 'uniswap', digits: 4,
    signals: { REDUCE: ['Curve monitor agent', 'Curve 3pool balances: USDC share rising'], HEDGE: ['Curve monitor agent', 'Curve 3pool balances: imbalance deepening'], RECENTER: ['Price oracle agent', 'USDC / USD on Kraken: back near 1.00'] },
    did: 'pulled all its liquidity hours before the pool price broke, cut its USDC exposure, and refused to re-enter early.',
    result: (strategies, start) => ({
      title: ['Worst loss ', [`${lossOf(strategies.makerMind, start).toFixed(1)}%`], ', against ', [`${lossOf(strategies.static, start).toFixed(1)}%`], ' for a fixed-range LP.'],
      facts: [['Lowest portfolio value', <><b>{money(strategies.makerMind.worst.value)}</b> MakerMind · {money(strategies.static.worst.value)} fixed-range LP</>],
        ['Against simply holding', <><b>{money(strategies.makerMind.worst.value)}</b> MakerMind · {money(strategies.hold.worst.value)} holding</>]] }),
  },
  hims: {
    title: 'HIMS weekend squeeze', sub: '29 August – 1 September 2026', asset: 'HIMS', venue: 'robinhood', digits: 2,
    signals: { REDUCE: ['Market hours agent', 'US market closed, token minting paused'], HEDGE: ['Price oracle agent', 'Pool price above the stock’s last close'], RECENTER: ['Price oracle agent', 'Pool price back near the stock’s close'] },
    did: 'withdrew half before the squeeze, sold into the spike, refused to buy back at the top, and re-entered once the price settled.',
    result: (strategies, start) => ({
      title: ['Finished highest at ', [money(strategies.makerMind.final.value)], '. A rule-based rebalancer lost ', [`${((1 - strategies.rule.final.value / start) * 100).toFixed(0)}%`], '.'],
      facts: [['Final portfolio value', <><b>{money(strategies.makerMind.final.value)}</b> MakerMind · {money(strategies.static.final.value)} fixed-range LP</>],
        ['Rule-based rebalancer', <>{money(strategies.rule.final.value)} final · {money(strategies.rule.worst.value)} at its lowest</>]] }),
  },
};

// Every recorded decision becomes the messages the agents exchange: data bought, proposal, verdict, fill.
function script(run, config) {
  const proposals = new Map(), beats = [], steps = [];
  let deployed = 1, range = { ...run.range };
  steps.push({ at: run.series[0][0], deployed, range: { ...range } });
  for (const [order, event] of run.events.entries()) {
    const at = Date.parse(event.at);
    if (event.analyst) {
      proposals.set(event.analyst.id, event.analyst);
      const [agent, signal] = config.signals[event.analyst.terms.type] ?? ['Data agent', 'Market reading'];
      beats.push({ at, rows: [
        { id: `${order}p`, actor: 'Analyst', agent, hold: 4600, text: `x402: asked the ${agent.toLowerCase()} for its reading, got "402 Payment Required", paid ${SIGNAL_PRICE} ℏ`,
          flow: { from: 'Analyst', to: 'Data', kind: 'pay', amount: SIGNAL_PRICE, packets: [{ from: 'Analyst', to: 'Data', label: 'GET /reading', kind: 'info' },
            { from: 'Data', to: 'Analyst', label: '402 Payment Required', kind: 'veto', delay: 1.4 }, { from: 'Analyst', to: 'Data', label: `PAY ${SIGNAL_PRICE} ℏ`, kind: 'pay', delay: 2.8 }] } },
        { id: `${order}d`, actor: 'Analyst', agent, text: `${agent}: ${signal}.`, flow: { from: 'Data', to: 'Analyst', kind: 'data', label: '200 OK' } },
        { id: `${order}a`, actor: 'Analyst', text: event.analyst.reason, flow: { from: 'Analyst', to: 'Quant', kind: 'info', label: 'PROPOSAL' } },
        { id: `${order}r`, actor: 'Risk Officer', veto: event.risk.verdict === 'VETO', text: `${event.risk.verdict === 'VETO' ? 'Veto' : 'Approved'}. ${event.risk.reason}`,
          flow: event.risk.verdict === 'VETO' ? { from: 'Risk Officer', to: 'Analyst', kind: 'veto', label: 'VETO' } : { from: 'Risk Officer', to: 'Owner', kind: 'info', label: 'APPROVED' } }] });
      continue;
    }
    const terms = proposals.get(event.id)?.terms ?? {};
    let text = `Filled at ${event.price.toFixed(config.digits)}.`, label = 'fill', direction = 'range', venues = [config.venue];
    if (terms.type === 'REDUCE') { deployed *= 1 - terms.reduceBps / 10_000; label = 'exit'; direction = 'toVault'; text = `Withdrew ${terms.reduceBps / 100}% of the liquidity to the vault at ${event.price.toFixed(config.digits)}.`; }
    if (terms.type === 'RECENTER') { deployed = terms.deployBps / 10_000; label = 're-enter'; direction = 'fromVault';
      range = { lower: event.price * (1 - terms.halfWidthBps / 10_000), upper: event.price * (1 + terms.halfWidthBps / 10_000) };
      text = `Opened a new range ±${terms.halfWidthBps / 100}% around ${event.price.toFixed(2)} with ${terms.deployBps / 100}% of the funds.`; }
    if (terms.type === 'HEDGE') { label = 'hedge'; direction = 'hedge'; venues = ['vault']; text = `Hedge: sold ${money(event.tradedQuote)} at ${event.price.toFixed(config.digits)} to hold ${terms.targetBaseBps / 100}% in ${config.asset}.`; }
    beats.push({ at, rows: [{ id: `${order}x`, actor: 'Executor', text, label, hold: 2600, capital: { venues, direction }, flow: REPORT }], step: { at, deployed, range: { ...range } } });
  }
  return { beats, steps };
}

export default function BacktestDesk({ mode }) {
  const config = EVENTS[mode];
  const [run, setRun] = useState(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [messages, setMessages] = useState([]);
  const [now, setNow] = useState({ active: null, flow: null, capital: null, agent: null });
  const [latest, setLatest] = useState({});
  const [steps, setSteps] = useState([]);
  const [markers, setMarkers] = useState([]);
  const [report, setReport] = useState(null);
  const [spent, setSpent] = useState(0);
  const queue = useRef([]);
  const busy = useRef(false);
  const cursor = useRef(0);
  const finished = useRef(false);

  useEffect(() => { fetch(`/backtests/${mode}.json`).then((response) => response.json()).then(setRun).catch(() => setRun(null)); }, [mode]);
  const plan = useMemo(() => (run ? script(run, config) : null), [run, config]);
  useEffect(() => { if (plan) setSteps([plan.steps[0]]); }, [plan]);
  const restart = useCallback(() => { queue.current = []; busy.current = false; cursor.current = 0; finished.current = false; setIndex(0); setMessages([]); setLatest({}); setMarkers([]);
    setSteps(plan ? [plan.steps[0]] : []); setReport(null); setSpent(0); setNow({ active: null, flow: null, capital: null, agent: null }); setPlaying(true); }, [plan]);

  // The price advances until it reaches a decision; then it waits while the agents' messages are shown one at a time.
  useEffect(() => {
    if (!run || !plan || !playing) return undefined;
    const pace = Math.max(1, Math.round(run.series.length / 260));
    const timer = setInterval(() => {
      if (busy.current) return;
      setIndex((current) => {
        const next = Math.min(run.series.length - 1, current + pace);
        const time = run.series[next][0];
        while (cursor.current < plan.beats.length && plan.beats[cursor.current].at <= time) { queue.current.push(plan.beats[cursor.current]); cursor.current += 1; }
        if (queue.current.length) busy.current = true;
        if (next >= run.series.length - 1 && !queue.current.length && !finished.current) {
          finished.current = true; setPlaying(false);
          setReport({ kicker: `${config.title} · ${config.sub} · recorded prices, simulated fills`, ...config.result(run.strategies, run.initialCapital), lines: [['Desk', config.did]] });
        }
        return next;
      });
    }, 70);
    return () => clearInterval(timer);
  }, [run, plan, playing, config]);
  useEffect(() => {
    let timer = 0;
    const reveal = () => {
      if (!busy.current) { timer = setTimeout(reveal, 200); return; }
      const beat = queue.current[0];
      const row = beat?.rows.shift();
      if (!row) {
        if (beat?.step) setSteps((current) => [...current, beat.step]);
        queue.current.shift();
        if (!queue.current.length) { busy.current = false; setNow((current) => ({ ...current, active: null, flow: null, capital: null })); }
        timer = setTimeout(reveal, 120); return;
      }
      setMessages((current) => [...current, { ...row, time: stamp(beat.at) }]);
      setLatest((current) => ({ ...current, [row.actor]: row.text }));
      setNow((current) => ({ active: row.actor, flow: row.flow ?? null, capital: row.capital ?? null, agent: row.agent ?? current.agent }));
      if (row.flow?.kind === 'pay') setSpent((current) => current + SIGNAL_PRICE);
      if (row.label) setMarkers((current) => [...current, { x: beat.at, label: row.label }]);
      timer = setTimeout(reveal, row.hold ?? 2100);
    };
    timer = setTimeout(reveal, 300);
    return () => clearTimeout(timer);
  }, []);

  const ready = !!(run && plan && steps.length);
  const point = ready ? run.series[Math.min(index, run.series.length - 1)] : null;
  const step = ready ? steps.at(-1) : null;
  const done = ready && index >= run.series.length - 1;
  const view = ready ? (() => {
    const start = run.series[0][0], end = run.series.at(-1)[0];
    const all = run.series.flatMap((row) => [row[1], row[2]]);
    const value = point[6];
    const venue = VENUES.find(({ id }) => id === config.venue);
    return {
      active: now.active, flow: now.flow, capital: now.capital, latest, hideMix: true, baseShare: 0.5, band: [0.2, 0.8],
      venues: VENUES.map((item) => item.id === config.venue ? { ...item, value: value * step.deployed, range: `range ${step.range.lower.toFixed(config.digits)} – ${step.range.upper.toFixed(config.digits)}` } : { ...item, value: 0, idleNote: 'not in this event' }),
      vault: value * (1 - step.deployed), total: value,
      chart: { height: 250, title: `${config.asset} price · ${config.sub}`, subtitle: `Recorded pool prices. The band is the desk's concentrated-liquidity range on ${venue.name}. It disappears when the desk has withdrawn to the vault.`,
        points: run.series.slice(0, index + 1).map((row) => [row[0], row[2]]), bucketMs: (end - start) / 46, domain: [start, end], yDomain: [Math.min(...all), Math.max(...all)], last: point[2], digits: config.digits === 4 ? 3 : 1,
        ranges: [{ id: config.venue, name: venue.name, logo: venue.logo, short: 'RANGE', color: VENUE_COLOR[config.venue], lower: step.range.lower, upper: step.range.upper, active: step.deployed > 0.001, weight: step.deployed, note: `${pct(step.deployed, 0)} deployed` }],
        markers, timeLabel: (time) => new Date(time).toISOString().slice(5, 16).replace('T', ' ') },
    };
  })() : null;
  const paying = now.flow?.kind === 'pay' || now.flow?.kind === 'data';
  const send = (raw) => { const text = raw.toLowerCase(); if (/replay|restart|again/.test(text) || (done && /play/.test(text))) restart(); else if (/pause|stop/.test(text)) setPlaying(false); else if (/play|resume|start/.test(text)) setPlaying(true); };

  return <main className={`desk3 mine ${fonts}`}>
    <section className="world">
      {ready ? <Scene view={view}>
        {AGENTS.map((agent) => { const speaking = view.active === agent.id; const to = view.flow?.from === agent.id ? view.flow.to : null;
          return <div key={agent.id} data-anchor={`agent:${agent.id}`} className={`tag3 agent ${agent.tone}${speaking ? ' on' : ''}`}>
            <b>{agent.label}</b><small>{agent.role}</small>
            {speaking && view.latest[agent.id] && <p>{to && <i>to {to === 'all' ? 'everyone' : to === 'Owner' ? 'you' : to === 'Data' ? (now.agent ?? 'the data agent').toLowerCase() : to}</i>}{view.latest[agent.id]}</p>}</div>; })}
        <div data-anchor="agent:Hub" className="tag3 agent hub"><b><img src="/logos/hedera.svg" alt="" />Hedera HCS</b><small>decision record</small></div>
        <div data-anchor="agent:Data" className={'tag3 agent data' + (paying ? ' on' : '')}><b>{now.agent ?? 'x402 data agents'}</b>
          <small>{paying ? (now.flow.kind === 'pay' ? `x402 · paying ${SIGNAL_PRICE} ℏ` : 'x402 · paid, reading delivered') : `x402 · ${spent.toFixed(3)} ℏ spent`}</small></div>
        {view.venues.map((venue) => <div key={venue.id} data-anchor={`venue:${venue.id}`} data-align="above" className={`tag3 venue${venue.value < 1 ? ' empty' : ''}${view.capital?.venues?.includes(venue.id) ? ' on' : ''}`} style={{ '--venue': VENUE_COLOR[venue.id] }}>
          <span><img src={venue.logo} alt="" /><b>{venue.name}</b></span><strong>{money(venue.value)}</strong><small>{venue.value < 1 ? (venue.idleNote ?? 'nothing deployed') : venue.range}</small></div>)}
        <div data-anchor="venue:vault" data-align="above" className={'tag3 venue vault' + (view.capital && (view.capital.venues.includes('vault') || ['toVault', 'fromVault'].includes(view.capital.direction)) ? ' on' : '')}>
          <span><b>Vault</b></span><strong>{money(view.vault)}</strong><small>idle · total {money(view.total)}</small></div>
      </Scene> : <p className="wait">Loading the recorded event…</p>}

      <header className="hud top">
        <Logo size={24} />
        <Modes mode={mode} />
        <div className="event"><span className="flag rec">BACKTEST</span><b>{config.title}</b><small>{config.sub} · recorded prices, simulated fills</small></div>
        <PoweredByHedera />
      </header>

      {ready && <div className="chartdock"><PriceChart {...view.chart} /></div>}

      {ready && <footer className="hud bottom">
        <button type="button" className={'inject' + (playing ? ' calm' : '')} onClick={() => (done ? restart() : setPlaying(!playing))}>{done ? 'Replay' : playing ? 'Pause' : 'Play'}</button>
        <span className="stat"><time>{stamp(point[0])} UTC</time> · {config.asset} <b>{point[2].toFixed(config.digits)}</b></span>
        <span className="stat">MakerMind <b>{money(point[6])}</b> · fixed-range LP {money(point[4])} · rule-based {money(point[5])} · holding {money(point[3])}</span>
        <span className="stat">Each portfolio starts with {money(run.initialCapital)}</span>
      </footer>}
      {report && <Report report={report} onClose={() => setReport(null)} />}
    </section>
    <Chat messages={messages} chips={[{ label: done ? 'Replay' : playing ? 'Pause' : 'Play', tone: playing ? '' : 'go' }]} onSend={send} placeholder="play · pause · replay" />
  </main>;
}
