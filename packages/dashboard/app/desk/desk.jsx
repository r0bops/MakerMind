'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Scene, { VENUE_COLOR } from './scene';
import { PayoffChart, PriceChart } from './chart';
import { FundedDesk, FundedPosition, SaucerswapPosition, fundedDeskSummary, fundedSummary, verifiedHoldings } from './position';
import { ExposurePanel, ScoringPanel, ShiftPanel, SourceBadge, VaultPanel, VerifiedActivity } from './verified-panels';
import WorkerLog from './worker-log';
import ScenarioPicker from './scenario-picker';
import ScenarioDesk, { createScenarioSession, scenarioView } from './scenario-desk';
import { MARKET_CASES } from '../../lib/market-scenarios';
import { usePressureTrade, PressureChart } from './pressure-trade';
import { BuyPressure } from './market-pressure';
import { DecisionPanel } from './decision-panel';
import { Info, Logo, PoweredByHedera, fonts } from '../brand';
import { applyRule, loadSetup, saveSetup } from '../../lib/intent';
import { ASSETS, assetOf } from '../../lib/assets';
import { dedupeActivity, eventMessage, paymentSpend, validActivityEvent } from '../../lib/activity';
import {
  ACTION_LABELS, GUARDRAILS, VENUES, createDesk, economics, execute, halfWidthOf, payoffCurve, positionValue, runPass, summary,
} from '../../lib/desk-engine';

const MODES = {
  live: { short: 'Live', title: 'mNVDA / mUSD', sub: 'Live price · simulated fills', tag: 'LIVE' },
  depeg: { short: 'USDC depeg', title: 'USDC depeg', sub: '10–13 March 2023 · recorded data, simulated fills', tag: 'BACKTEST', venue: 'uniswap', chain: 'Ethereum · recorded pool', digits: 4 },
  hims: { short: 'HIMS squeeze', title: 'HIMS weekend squeeze', sub: '29 Aug – 1 Sep 2026 · recorded data, simulated fills', tag: 'BACKTEST', venue: 'robinhood', chain: 'Robinhood Chain · recorded pool', digits: 2 },
};
const VERIFIED_SOURCE = { short: 'Verified testnet', title: 'Verified testnet', sub: 'Public testnet reads · no simulated fills', tag: 'VERIFIED' };
const SIMULATED_SOURCE = { short: 'Simulation', title: 'mNVDA / mUSD', sub: 'Live price · simulated fills', tag: 'SIMULATED' };
const AGENTS = [
  { id: 'Analyst', label: 'Analyst', role: 'market and data', tone: 'analyst' },
  { id: 'Quant', label: 'Quant', role: 'scores actions', tone: 'quant' },
  { id: 'Risk Officer', label: 'Risk Officer', role: 'guardrail, veto', tone: 'risk' },
  { id: 'Owner', label: 'You', role: 'owner chat', tone: 'owner' },
  { id: 'Executor', label: 'Executor', role: 'moves capital', tone: 'executor' },
];
const TONE = Object.fromEntries(AGENTS.map(({ id, tone }) => [id, tone]));
const money = (value, digits = 0) => value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const pct = (value, digits = 1) => `${(value * 100).toFixed(digits)}%`;
const clock = (at) => new Date(at).toISOString().slice(11, 19);
const stamp = (at) => new Date(at).toISOString().slice(5, 16).replace('T', ' ');

const REPORT = { from: 'Executor', to: 'all', kind: 'info', label: 'SETTLED' };

// What each event says in the chat, and the message it sends across the mesh.
function read(event) {
  const { type, payload, actor } = event;
  const say = (text, flow, extra = {}) => ({ text, flow, ...extra });
  if (type === 'payment.settled') return say(`x402: asked the data service for the volatility forecast, got "402 Payment Required", paid ${payload.amount} ${payload.asset}`,
    { from: 'Analyst', to: 'Data', kind: 'pay', amount: payload.amount, packets: [
      { from: 'Analyst', to: 'Data', label: 'GET /volatility', kind: 'info' },
      { from: 'Data', to: 'Analyst', label: '402 Payment Required', kind: 'veto', delay: 1.5 },
      { from: 'Analyst', to: 'Data', label: `PAY ${payload.amount} ℏ`, kind: 'pay', delay: 3.0 }] }, { hold: 5200 });
  if (type === 'signal') return say(`Hourly volatility ${payload.value}${payload.source === 'injected' ? ' (test reading you injected)' : payload.source === 'paid' ? ' (paid forecast delivered)' : ' (free estimate)'}`,
    payload.source === 'paid' ? { from: 'Data', to: 'Analyst', kind: 'data', label: `200 OK · σ ${payload.value}` }
      : payload.source === 'injected' ? { from: 'Owner', to: 'Analyst', kind: 'test', label: `TEST σ ${payload.value}` } : null);
  if (type === 'proposal') return say(payload.task, { from: 'Analyst', to: 'Quant', kind: 'info', label: 'PROPOSAL' });
  if (type === 'score') { const best = payload.options.find(({ chosen }) => chosen) ?? payload.options[0];
    return say(`${best.label}: ${best.score >= 0 ? '+' : ''}${best.score.toFixed(2)} an hour against keeping. ${payload.options.length} actions scored.`, { from: 'Quant', to: 'Risk Officer', kind: 'info', label: 'SCORES' }); }
  if (type === 'route') { const chosen = payload.routes.find(({ id }) => id === payload.chosen);
    return say(`Route: ${chosen.label.toLowerCase()} (${payload.routes.map(({ label, cost, blocked }) => `${label.split(' ')[0].toLowerCase()} ${blocked ? 'blocked' : cost.toFixed(2)}`).join(', ')})`, { from: 'Quant', to: 'Risk Officer', kind: 'info', label: 'ROUTE' }); }
  if (type === 'risk.verdict') return payload.status === 'VETO' ? say(`Veto: ${payload.action}. ${payload.reason}`, { from: 'Risk Officer', to: 'Analyst', kind: 'veto', label: 'VETO' }, { veto: true })
    : say(`Approved. ${payload.reason}`, { from: 'Risk Officer', to: 'Owner', kind: 'info', label: 'APPROVED' });
  if (type === 'approval.requested') return say(`Needs your approval: ${payload.action}`, { from: 'Risk Officer', to: 'Owner', kind: 'test', label: 'APPROVE?' }, { ask: true });
  if (type === 'approval.auto') return say('Inside the guardrail. Approved automatically.', { from: 'Owner', to: 'Executor', kind: 'info', label: 'GO · AUTO' });
  if (type === 'approval.owner') return say(payload.approved ? 'Approved.' : 'Rejected.', payload.approved ? { from: 'Owner', to: 'Executor', kind: 'info', label: 'GO' } : { from: 'Owner', to: 'Analyst', kind: 'veto', label: 'REJECTED' });
  if (type === 'position.changed') return say(payload.change === 'reduce' ? `Withdrew ${payload.removed} from every venue to the vault` : payload.change === 'redeploy' ? 'Redeployed idle funds from the vault'
    : `${payload.venue}: range now ${payload.range[0].toFixed(2)} – ${payload.range[1].toFixed(2)}`, REPORT, { capital: { venues: payload.venues, direction: payload.direction ?? 'range' } });
  if (type === 'venue.transfer') return say(`Bridge ${payload.status === 'IN_TRANSIT' ? 'sent' : 'delivered'}: ${payload.amount} mUSD, ${payload.venue}, via ${payload.via}`, payload.status === 'DELIVERED' ? REPORT : null, { capital: { venues: payload.venues, direction: 'bridge' } });
  if (type === 'hedge.updated') return say(`Hedge settled. Asset share ${payload.beforePct}% → ${payload.afterPct}%. ${payload.route}.`, REPORT, { capital: { venues: ['vault'], direction: 'hedge' } });
  return actor === 'Executor' || type.startsWith('agent.') ? null : say(payload.text ?? type, null);
}

function Chat({ title, sub, messages, chips, onSend, placeholder }) {
  const [text, setText] = useState('');
  const box = useRef(null);
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [messages.length]);
  const submit = (event) => { event.preventDefault(); if (text.trim()) { onSend(text.trim()); setText(''); } };
  return <aside className="talk">
    <header><b>{title}</b><Info side="left">{sub}</Info></header>
    <ol ref={box}>{messages.map((message) => <li key={message.id} className={(TONE[message.actor] ?? 'sys') + (message.veto ? ' veto' : '') + (message.ask ? ' ask' : '') + (message.mine ? ' mine' : '')}>
      <b>{message.actor === 'Owner' ? 'You' : message.actor}<time title={message.at ?? undefined}>{message.time}</time>{message.test && <em>TEST</em>}</b><p>{message.text}</p>
      {(message.decisionId || message.links?.length) && <small className="message-ref">{message.decisionId && <span>decision {message.decisionId.length > 28 ? `${message.decisionId.slice(0, 14)}…${message.decisionId.slice(-8)}` : message.decisionId}</span>}
        {message.links?.map((link) => <a key={link.href} href={link.href} target="_blank" rel="noreferrer">{link.label} ↗</a>)}</small>}</li>)}</ol>
    <div className="chips">{chips.map((chip) => <button type="button" key={chip.label} className={chip.tone ?? ''} onClick={() => onSend(chip.send ?? chip.label)}>{chip.label}</button>)}</div>
    <form onSubmit={submit}>
      <input value={text} onChange={(event) => setText(event.target.value)} placeholder={placeholder} aria-label="Message the desk" />
      <button type="submit" aria-label="Send">↑</button>
    </form>
  </aside>;
}

// ---------------------------------------------------------------- live

const STEP_MS = 2100, PASS_MS = 5000;   // one message at a time, with time to read it
function useLive(enabled, assetId, openPressure) {
  const asset = assetOf(assetId);
  const [market, setMarket] = useState(null);
  const [desk, setDesk] = useState(null);
  const [shown, setShown] = useState(null);
  const [guardrail, setGuardrail] = useState({ ...GUARDRAILS.balanced });
  const [approval, setApproval] = useState({ mode: 'auto', ask: [] });
  const [running, setRunning] = useState(false);
  const [messages, setMessages] = useState([{ id: 'hello', actor: 'Desk', time: '', text: 'Set a guardrail and an approval rule, then press Start.' }]);
  const [active, setActive] = useState(null);
  const [latest, setLatest] = useState({});
  const [flow, setFlow] = useState(null);
  const [capital, setCapital] = useState(null);
  const [history, setHistory] = useState([]);
  const [ticks, setTicks] = useState([]);
  const [markers, setMarkers] = useState([]);
  const [chain, setChain] = useState(null);
  const [clockNow, setClockNow] = useState(Date.now());
  const [idle, setIdle] = useState(true);
  const queue = useRef([]);
  const state = useRef({});
  const flowShares = useRef(VENUES.map(({ flowShare }) => flowShare));
  state.current = { desk, market, guardrail, approval, chain };

  // A different asset is a different desk: drop everything read for the previous one.
  useEffect(() => { setMarket(null); setDesk(null); setShown(null); setTicks([]); setChain(null); setHistory([]); setMarkers([]);
    setActive(null); setFlow(null); setCapital(null); setLatest({}); queue.current = []; }, [asset.id]);
  // Switching to verified (or a backtest) disposes the simulation's timers, queue and
  // in-flight animation state. It must not keep advancing a verified total.
  useEffect(() => {
    if (enabled) return;
    queue.current = [];
    setActive(null); setFlow(null); setCapital(null); setIdle(true); setRunning(false);
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return undefined;
    let stop = false;
    // Start from the last reading this browser saw, so a slow or rate-limited source never blocks the desk.
    try { const saved = JSON.parse(window.localStorage.getItem(`makermind.market.${asset.id}`) ?? 'null'); if (saved?.price && Date.now() - saved.at < 6 * 3_600_000) setMarket((current) => current ?? { ...saved, stale: true }); } catch { /* nothing saved */ }
    const load = async () => { try { const body = await (await fetch(`/api/desk/market?asset=${asset.id}`)).json();
      if (!stop && body.price) { setMarket(body); setTicks((current) => [...current, [Date.now(), body.price]].slice(-400));
        try { window.localStorage.setItem(`makermind.market.${asset.id}`, JSON.stringify(body)); } catch { /* private mode */ } } } catch { /* keep the last reading */ } };
    load();
    const timer = setInterval(load, 30_000);
    return () => { stop = true; clearInterval(timer); };
  }, [enabled, asset.id]);
  const setup = useRef(null);
  useEffect(() => { const saved = loadSetup(); if (!saved) return; setup.current = saved;
    if (saved.guardrail) setGuardrail(saved.guardrail); if (saved.approval) setApproval(saved.approval);
    if (saved.shares) flowShares.current = VENUES.map(({ id }) => saved.shares[id] ?? 0);
    setMessages([{ id: 'hello', actor: 'Desk', time: '', text: `${saved.demoWalletAccount ? `Demo wallet ${saved.demoWalletAccount}. ${saved.fundingSnapshot ? `Allocated ${saved.fundingSnapshot.allocationPercent}% of its ${saved.fundingSnapshot.available} testnet ${saved.fundingSnapshot.symbol} at setup. ` : ''}` : ''}Your desk is set up: ${Number(saved.capital).toLocaleString('en-US', { maximumFractionDigits: 6 })} ${saved.asset === 'eth' ? 'USDC' : 'mUSD'} in virtual capital on ${Object.keys(saved.shares ?? {}).length || 3} venues. Press Start.` }]); }, []);
  useEffect(() => {
    if (!enabled) return undefined;
    let stop = false;
    const load = async () => { try { const body = await (await fetch(`/api/desk/chain?asset=${asset.id}`)).json(); if (!stop) setChain(body); } catch { /* keep the last reading */ } };
    load();
    const timer = setInterval(load, 30_000), tick = setInterval(() => setClockNow(Date.now()), 5000);
    return () => { stop = true; clearInterval(timer); clearInterval(tick); };
  }, [enabled, asset.id]);
  // Only build the desk from a price that belongs to the chosen asset.
  useEffect(() => { if (market && (market.asset ?? 'nvda') === asset.id && !desk) { const fresh = createDesk({ price: market.price, capital: setup.current?.capital ?? 10_000, shares: setup.current?.shares ?? null }); setDesk(fresh); setShown(fresh); setHistory([{ at: 0, desk: fresh }]); } }, [market, desk, asset.id]);

  const say = useCallback((actor, text, extra = {}) => setMessages((current) => [...current, { id: `${Date.now()}-${current.length}`, actor, time: clock(Date.now()), text, ...extra }].slice(-120)), []);
  const push = useCallback((events, after) => { setIdle(false); queue.current.push(...events.map((event) => ({ event })), ...(after ? [{ after }] : [])); }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    let timer = 0;
    // Reveal one queued event at a time. Quiet steps pass quickly; a step with a message holds long enough to read.
    const reveal = () => {
      const item = queue.current.shift();
      if (!item) { setActive(null); setFlow(null); setCapital(null); setIdle(true); return 500; }
      if (item.after) { setShown(item.after); setHistory((current) => [...current, { at: Date.now(), desk: item.after }].slice(-200)); return 60; }
      const { event } = item;
      const line = read(event);
      setActive(event.type === 'agent.completed' ? null : event.actor);
      if (!line) return 250;
      setLatest((current) => ({ ...current, [event.actor]: line.text }));
      setFlow(line.flow); setCapital(line.capital ?? null);
      say(event.actor, line.text, { veto: line.veto, ask: line.ask, test: event.payload.source === 'injected' || event.payload.injected });
      if (line.capital && event.type !== 'venue.transfer') setMarkers((current) => [...current, { x: Date.now(), label: event.payload.change ?? 'hedge', color: '#4ade80' }].slice(-8));
      return line.hold ?? (line.capital ? STEP_MS + 1400 : STEP_MS);
    };
    const step = () => { timer = setTimeout(step, reveal()); };
    timer = setTimeout(step, 400);
    return () => { clearTimeout(timer); queue.current = []; };
  }, [enabled, say]);

  useEffect(() => {
    if (!enabled || !running) return undefined;
    const pass = () => {
      const now = state.current;
      if (!now.desk || !now.market || now.desk.pending || queue.current.length) return;
      const drift = flowShares.current.map((share) => share <= 0 ? 0 : Math.max(0.08, share + (Math.random() - 0.5) * 0.06));
      const sum = drift.reduce((total, share) => total + share, 0);
      flowShares.current = drift.map((share) => share / sum);
      const result = runPass(now.desk, { price: now.market.price, liveVol: now.market.hourlyVol, guardrail: now.guardrail, approval: now.approval,
        flowShares: flowShares.current, elapsedHours: PASS_MS / 3_600_000, at: Date.now(),
        outOfSync: Object.fromEntries(Object.values(now.chain?.venues ?? {}).filter((quote) => !quote.inSync).map((quote) => [quote.id, quote.stale && Math.abs(quote.gap) <= 0.01 ? 'too thin to trade against' : `${(quote.gap * 100).toFixed(1)}% away`])) });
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
    say('Owner', raw, { mine: true });
    if (/^(start|run|go)\b/.test(text)) { setRunning(true); return reply('Desk started.'); }
    if (/^(pause|stop)\b/.test(text)) { setRunning(false); return reply('Desk paused. Nothing moves until you start it again.'); }
    if (/(shock|volatil|inject|vol\b|σ)/.test(text)) {
      const value = number(/(\d+(?:\.\d+)?)\s*%/);
      if (/live|real|reset|stop/.test(text) || value == null) return reply('The asset chart uses its market feed.');
      openPressure(Math.max(5, Math.min(500, Math.round(value * 20) * 5))); return reply('Review the buy against the Hedera testnet pool.');
    }
    const rule = applyRule(raw, guardrail, approval);
    if (rule) { setGuardrail(rule.guardrail); setApproval(rule.approval); return reply(rule.reply); }
    return reply('I did not catch that. Try "conservative", "auto-approve", "ask me before hedges", "max 30% per action", "try a 3% price shock" or "pause".');
  };

  if (!enabled || !market || (market.asset ?? 'nvda') !== asset.id || !desk || !shown) return { ready: false, send, messages };
  const hourlyVol = market.hourlyVol;
  const totals = summary(shown);
  const econ = economics(shown, hourlyVol);
  const now = Date.now();
  const from = now - 140 * 60_000;
  const price = [...market.closes.filter(([time]) => time >= from && time < (ticks[0]?.[0] ?? now)), ...ticks];
  const pending = desk.pending && idle ? desk.pending : null;
  return {
    ready: true, send, messages, active, latest, flow, capital, pending, running, hourlyVol, econ, market, shown, chain, priceAge: Math.max(0, Math.round((clockNow - market.at) / 60_000)),
    guardrail, approval, hasSetupCapital: setup.current?.capital != null, setupShares: setup.current?.shares, assetSymbol: asset.symbol, setRunning, decide,
    spent: desk.spent, budget: guardrail.dataBudget,
    chart: { title: asset.chart, subtitle: 'Each candle is three minutes. The coloured bands are where each venue’s liquidity is active: fees are earned only while the price is inside a band.',
      points: price, bucketMs: 3 * 60_000, domain: [Math.floor(now / 180_000) * 180_000 - 42 * 180_000, Math.floor(now / 180_000) * 180_000 + 2 * 180_000], last: market.price, digits: 2,
      ranges: shown.venues.map((venue) => { const value = positionValue(venue.position, shown.price); return { id: venue.id, name: venue.name, logo: venue.logo, short: venue.name.slice(0, 3).toUpperCase(), color: VENUE_COLOR[venue.id],
        lower: venue.position.lower, upper: venue.position.upper, active: value > 1, weight: 1, note: `±${pct(halfWidthOf(venue.position), 2)}`, quote: chain?.venues?.[venue.id] ?? null }; }),
      markers: markers.filter(({ x }) => x >= from), timeLabel: (time) => new Date(time).toISOString().slice(11, 16) + ' UTC' },
    venues: shown.venues.map((venue) => { const value = positionValue(venue.position, shown.price);
      return { ...venue, value, range: `±${pct(halfWidthOf(venue.position), 2)} · flow ${pct(venue.flowShare, 0)}` }; }),
    vault: totals.idle, total: totals.value, baseShare: totals.baseShare, band: guardrail.baseBand,
    note: `${guardrail.label} guardrail · ${approval.mode === 'auto' ? 'auto-approve' : approval.mode === 'manual' ? 'asks every time' : `asks before ${approval.ask.map((id) => ACTION_LABELS[id].toLowerCase()).join(', ')}`} · data ${desk.spent.toFixed(3)} / ${guardrail.dataBudget} ℏ · ${totals.value - totals.hold >= 0 ? '+' : ''}${money(totals.value - totals.hold, 2)} against holding`,
    chips: pending ? [{ label: 'Approve', tone: 'go' }, { label: 'Reject', tone: 'stop' }]
      : [{ label: running ? 'Pause' : 'Start', tone: running ? '' : 'go' }, { label: approval.mode === 'auto' ? 'Ask me before hedges' : 'Auto-approve' },
        { label: guardrail.label === 'Conservative' ? 'Balanced' : 'Conservative' }, { label: 'Try a 3% price shock' }],
  };
}

// ---------------------------------------------------------------- verified testnet

// The verified view is deliberately separate from the simulated desk. It never
// starts runPass, never creates a fill, and never lets a queued animation touch
// the position total. Its only inputs are public reads and the backend stream.
function useVerified(enabled, assetId) {
  const [snapshot, setSnapshot] = useState(null);
  const [events, setEvents] = useState([]);
  const [messages, setMessages] = useState([{ id: 'verified-hello', actor: 'Desk', time: '', text: 'Verified testnet view. Public reads only; no simulated fill advances this capital.' }]);
  const [active, setActive] = useState(null);
  const [flow, setFlow] = useState(null);
  const [latest, setLatest] = useState({});
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState(null);
  const [connection, setConnection] = useState('connecting');
  const [liveStatus, setLiveStatus] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const queue = useRef([]);
  const seen = useRef(new Set());
  const spend = useRef(0);
  const cap = useRef(null);

  useEffect(() => {
    if (!enabled) { setSnapshot(null); return undefined; }
    let stop = false;
    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await fetch(`/api/desk/verified?asset=${assetId}`, { signal: controller.signal, cache: 'no-store' });
        const body = await response.json().catch(() => null);
        if (!response.ok) throw new Error(body?.error ?? body?.reason ?? `Verified snapshot returned HTTP ${response.status}`);
        if (stop) return;
        setSnapshot(body);
        setError(null);
      } catch (reason) {
        if (!stop && reason.name !== 'AbortError') setError(reason.message);
      }
    };
    load();
    const timer = setInterval(load, 30_000);
    return () => { stop = true; controller.abort(); clearInterval(timer); };
  }, [enabled, assetId, refreshKey]);

  useEffect(() => {
    if (!enabled) return;
    queue.current = [];
    seen.current = new Set();
    spend.current = 0;
    cap.current = null;
    setEvents([]);
    setMessages([{ id: 'verified-hello', actor: 'Desk', time: '', text: 'Verified testnet view. Public reads only; no simulated fill advances this capital.' }]);
    setActive(null);
    setFlow(null);
    setLatest({});
    setPaused(false);
    setConnection('connecting');
    setLiveStatus(null);
    setError(null);
  }, [enabled, assetId]);

  const owner = snapshot?.owner ?? null;
  const vault = snapshot?.vault ?? null;
  useEffect(() => {
    if (!enabled || !owner) return undefined;
    const query = new URLSearchParams({ mode: 'live', owner });
    if (vault) query.set('vault', vault);
    const stream = new EventSource(`/api/events?${query}`);
    const onEvent = (message) => {
      try {
        const event = JSON.parse(message.data);
        if (!validActivityEvent(event) || seen.current.has(event.id)) return;
        seen.current.add(event.id);
        setEvents((current) => dedupeActivity([...current, event]).slice(-300));
        if (event.type === 'payment.settled') spend.current += Number(event.payload.amount) || 0;
        queue.current.push(event);
      } catch { /* Ignore malformed frames. */ }
    };
    const onStatus = (message) => {
      try {
        const status = JSON.parse(message.data);
        setLiveStatus(status);
        if (status.budget) cap.current = status.budget.limit;
        if (status.owner && status.owner !== owner) {
          // A stream for another owner is never mixed into this view.
          stream.close();
        }
      } catch { /* Ignore malformed status. */ }
    };
    stream.addEventListener('market-event', onEvent);
    stream.addEventListener('stream-status', onStatus);
    stream.onopen = () => setConnection('connected');
    stream.onerror = () => setConnection('reconnecting');
    return () => {
      stream.removeEventListener('market-event', onEvent);
      stream.removeEventListener('stream-status', onStatus);
      stream.close();
      queue.current = [];
    };
  }, [enabled, owner, vault]);

  useEffect(() => {
    if (!enabled || paused) return undefined;
    const timer = setInterval(() => {
      const event = queue.current.shift();
      if (!event) { setActive(null); setFlow(null); return; }
      const line = eventMessage(event, { spend: spend.current, cap: cap.current });
      const actor = event.actor === 'Quant engine' ? 'Quant' : event.actor;
      setActive(actor);
      setLatest((current) => ({ ...current, [actor]: line.text }));
      setFlow(line.flow);
      setMessages((current) => [...current, { id: event.id, actor, time: clock(event.at), at: event.at,
        text: line.text, links: line.links, decisionId: event.decisionId, veto: line.veto, ask: line.ask }].slice(-200));
    }, 650);
    return () => clearInterval(timer);
  }, [enabled, paused]);

  const send = (raw) => {
    const text = raw.toLowerCase();
    const reply = (message) => setMessages((current) => [...current, { id: `${Date.now()}-${current.length}`, actor: 'Desk', time: clock(Date.now()), text: message }].slice(-200));
    setMessages((current) => [...current, { id: `${Date.now()}-${current.length}`, actor: 'Owner', time: clock(Date.now()), text: raw, mine: true }].slice(-200));
    if (/^(pause|stop)\b/.test(text)) { setPaused(true); return reply('Visual playback paused. This does not revoke execution on the vault; use the Vault controls for that.'); }
    if (/^(resume|play)\b/.test(text)) { setPaused(false); return reply('Visual playback resumed.'); }
    if (/refresh|reload/.test(text)) { setRefreshKey((value) => value + 1); return reply('Refreshing the verified snapshot. Existing receipts keep their original timestamps.'); }
    if (/revoke|withdraw|vault/.test(text)) return reply('Vault execution and withdrawal are owner-signed actions on the Vault page. Pausing this playback cannot move or revoke capital.');
    return reply('The verified view reads public testnet state. Try "pause" (playback), "resume", "refresh", or open the Vault controls.');
  };

  if (!enabled) return { ready: false, send, messages, events };
  const position = snapshot?.position ?? null;
  const funded = fundedSummary(position);
  const holdings = verifiedHoldings(snapshot, error);
  const source = snapshot?.source ?? {};
  const observedAt = source.chain?.observedAt ?? snapshot?.observedAt ?? null;
  const status = position?.status === 'unavailable' || !position ? 'read unavailable'
    : position.status === 'cached' || position.stale ? 'cached snapshot'
      : position.status === 'empty' ? 'no liquidity' : 'verified position';
  const hubMessages = liveStatus?.events ?? events.length;
  const note = `VERIFIED TESTNET · owner ${snapshot?.owner ?? 'not read'} · vault ${snapshot?.vault ?? 'not read'} · ${status} · observed ${observedAt ? stamp(observedAt) : 'unavailable'} · source ${source.chain?.source ?? 'unavailable'}`;
  return {
    ready: true, verified: true, send, messages, active, latest, flow, capital: null, pending: null, running: false, dial: null,
    hourlyVol: null, econ: null, market: null, chain: snapshot?.chain ?? null, priceAge: null, spent: spend.current, budget: cap.current,
    setDial: () => {}, setRunning: () => {}, decide: () => {},
    position, funded, snapshot, events, paused, setPaused, connection, error, liveStatus, note,
    venues: VENUES.map(venue => ({ ...venue, ...holdings[venue.id] })), idleHoldings: holdings.vault, source, observedAt, status, hubMessages,
    exposure: snapshot?.exposure ?? (error ? { status: 'unavailable', reason: error, source: 'owner-exposure-ledger' } : null),
    shifts: snapshot?.shifts ?? (error ? { status: 'unavailable', reason: error, source: 'venue-settlement-journal', shifts: [] } : null),
    scoring: snapshot?.scoring ?? (error ? { status: 'unavailable', reason: error, source: 'quant-scoring' } : null),
    vaultState: snapshot?.vaultState ?? (error ? { live: false, error } : null), chart: null, chips: [{ label: paused ? 'Resume playback' : 'Pause playback', send: paused ? 'resume' : 'pause' }, { label: 'Refresh verified read', send: 'refresh' }],
  };
}

// ---------------------------------------------------------------- backtest

function useBacktest(mode, replayRevision) {
  const [run, setRun] = useState(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const enabled = mode !== 'live';
  useEffect(() => { if (!enabled) return; setRun(null); setIndex(0); setPlaying(false);
    const request = new AbortController();
    fetch(`/backtests/${mode}.json`, { signal: request.signal }).then(response => response.json())
      .then(data => { if (!request.signal.aborted) setRun(data); }).catch(() => { if (!request.signal.aborted) setRun(null); });
    return () => request.abort(); }, [mode, enabled, replayRevision]);
  useEffect(() => {
    if (!enabled || !playing || !run) return undefined;
    const timer = setInterval(() => setIndex((current) => { if (current >= run.series.length - 1) { setPlaying(false); return current; } return Math.min(run.series.length - 1, current + speed); }), 85);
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
        rows.push({ id: `${order}a`, at, actor: 'Analyst', text: event.analyst.reason, flow: { from: 'Analyst', to: 'Quant', kind: 'info', label: 'PROPOSAL' } });
        rows.push({ id: `${order}r`, at: at + 1, actor: 'Risk Officer', veto: event.risk.verdict === 'VETO', text: `${event.risk.verdict === 'VETO' ? 'Veto' : 'Approved'}. ${event.risk.reason}`,
          flow: event.risk.verdict === 'VETO' ? { from: 'Risk Officer', to: 'Analyst', kind: 'veto', label: 'VETO' } : { from: 'Risk Officer', to: 'Owner', kind: 'info', label: 'APPROVED' } });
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
  const fresh = last && now - last.at < (end - start) / 28;
  const step = derived.steps.filter(({ at }) => at <= now).at(-1);
  const done = index >= run.series.length - 1;
  const value = point[6];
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
    active: fresh ? last.actor : null, flow: fresh ? last.flow ?? (last.actor === 'Executor' ? REPORT : null) : null, capital: fresh ? last.capital ?? null : null,
    latest: { ...Object.fromEntries(AGENTS.map((agent) => [agent.id, rows.findLast(({ actor }) => actor === agent.id)?.text])),
      Quant: `MakerMind ${money(value)} · hold ${money(point[3])} · static LP ${money(point[4])} · rule-based ${money(point[5])}`, Owner: 'Auto-approve inside the guardrail (recorded run)' },
    chart: { title: `${mode === 'depeg' ? 'USDC price in US dollars' : 'HIMS stock-token price'}, ${config.sub.split(' · ')[0]}`,
      subtitle: `Recorded pool prices. The band is the desk’s range on ${VENUES.find(({ id }) => id === config.venue).name}; it disappears when the desk has withdrawn to the vault.`,
      points: seen.map((row) => [row[0], row[2]]), bucketMs: (end - start) / 46, domain: [start, end], yDomain: [Math.min(...all), Math.max(...all)], last: point[2], digits: config.digits === 4 ? 3 : 1,
      ranges: [{ id: config.venue, name: VENUES.find(({ id }) => id === config.venue).name, logo: VENUES.find(({ id }) => id === config.venue).logo, short: 'RANGE', color: VENUE_COLOR[config.venue], lower: step.range.lower, upper: step.range.upper,
        active: step.deployed > 0.001, weight: step.deployed, note: `${pct(step.deployed, 0)} deployed` }],
      markers: derived.rows.filter((row) => row.label && row.at <= now).map((row) => ({ x: row.at, label: row.label })), timeLabel: (time) => new Date(time).toISOString().slice(5, 16).replace('T', ' ') },
    venues: VENUES.map((venue) => venue.id === config.venue ? { ...venue, chain: config.chain, value: value * step.deployed, range: `${step.range.lower.toFixed(config.digits)} – ${step.range.upper.toFixed(config.digits)}` }
      : { ...venue, value: 0, idleNote: 'not in this event' }),
    headLabel: `${mode === 'depeg' ? 'USDC' : 'HIMS'} ${point[2].toFixed(config.digits)}`,
    vault: value * (1 - step.deployed), total: value, baseShare: 0.5, band: [0.2, 0.8], hideMix: true,
    note: `${run.market} · price ${point[1].toFixed(config.digits)} · hold ${money(point[3])} · static LP ${money(point[4])} · rule-based LP ${money(point[5])}`,
    chips: [{ label: playing ? 'Pause' : done ? 'Replay' : 'Play', tone: playing ? '' : 'go' }, { label: '1×' }, { label: '2×' }, { label: '4×' }],
  };
}

// ---------------------------------------------------------------- screen

function BalanceLines({ balances }) {
  return balances.map((balance, index) => {
    const label = balance.replace(/^\d+\.\d{9,}(?= )/, value =>
      Number(value).toLocaleString('en-US', { maximumSignificantDigits: 7 }));
    return <strong className="native-balance" title={balance} key={index}>{label}</strong>;
  });
}

export default function Desk({ initialMode, initialSource, initialAsset, initialView }) {
  const [mode, setModeState] = useState(typeof initialMode === 'string' && Object.hasOwn(MODES, initialMode) ? initialMode : 'live');
  const [source, setSourceState] = useState(initialView === 'pressure' || initialMode === 'verified' || initialSource === 'verified' ? 'verified' : 'simulated');
  const [tab, setTab] = useState('price');
  const [worker, setWorker] = useState(null);
  const [vtab, setVtab] = useState(initialView === 'funded' ? 'desk' : 'position');
  const [focus, setFocus] = useState(null);     // null shows all three; 'chart', 'venues' or 'agents' fills the space
  useEffect(() => { const onKey = (event) => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) setFocus(null); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, []);
  useEffect(() => {
    if (initialMode !== 'verified') return;
    const params = new URLSearchParams({ mode: 'live', source: 'verified' });
    if (typeof initialAsset === 'string' && Object.hasOwn(ASSETS, initialAsset)) params.set('asset', initialAsset);
    if (initialView === 'funded') params.set('view', 'funded');
    window.history.replaceState(null, '', `/desk?${params}`);
  }, [initialMode, initialAsset, initialView]);
  const deskUrl = (nextMode = mode, nextSource = source) => nextMode === 'live'
    ? (nextSource === 'verified' ? '/desk?mode=live&source=verified' : '/desk')
    : `/desk?mode=${nextMode}`;
  const setMode = (next) => { clearCase(); setModeState(next); window.history.replaceState(null, '', deskUrl(next, source)); };
  const setSource = (next) => { clearCase(); setSourceState(next); window.history.replaceState(null, '', deskUrl(mode, next)); };
  const hasInitialAsset = typeof initialAsset === 'string' && Object.hasOwn(ASSETS, initialAsset);
  const [assetId, setAssetId] = useState(hasInitialAsset ? initialAsset : 'nvda');
  useEffect(() => {
    if (hasInitialAsset || initialView === 'funded') return;
    const savedAsset = loadSetup()?.asset;
    if (typeof savedAsset === 'string' && Object.hasOwn(ASSETS, savedAsset)) setAssetId(savedAsset);
  }, [hasInitialAsset, initialView]);
  // Changing asset restarts the desk on that asset's own price.
  const chooseAsset = (next) => {
    const url = new URL(deskUrl(), window.location.origin);
    url.searchParams.set('asset', next);
    if (mode === 'live' && source === 'simulated') saveSetup({ ...(loadSetup() ?? {}), asset: next });
    if (mode === 'live' && source === 'verified' && vtab === 'desk') url.searchParams.set('view', 'funded');
    window.location.href = url.href;
  };
  const [pressureBps, setPressureBps] = useState(initialView === 'pressure' ? 0 : null);
  const [marketCase, setMarketCase] = useState(null);
  const [session, setSession] = useState(null);
  const headerRef = useRef(null);
  const footerRef = useRef(null);
  useEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const footer = footerRef.current;
    const measure = () => {
      header.parentElement.style.setProperty('--desk-header-height', header.offsetHeight + 'px');
      header.parentElement.style.setProperty('--desk-footer-height', footer.offsetHeight + 'px');
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    observer.observe(footer);
    return () => observer.disconnect();
  }, []);
  const [baseline, setBaseline] = useState(null);
  const [pressureQuote, setPressureQuote] = useState(null);
  const [buySelection, setBuySelection] = useState(0);
  const pressureTrade = usePressureTrade();
  const live = useLive(mode === 'live' && source === 'simulated', assetId, bps => chooseScenario('buy', bps));
  function showPriceChart() {
    setTab('price');
    setFocus(current => current === 'chart' ? current : null);
  }
  function resetShock() {
    setPressureQuote(null);
    setBaseline(null);
  }
  const verified = useVerified(mode === 'live' && source === 'verified', assetId);
  const [replayRevision, setReplayRevision] = useState(0);
  const back = useBacktest(mode, replayRevision);
  useEffect(() => {
    if (marketCase && live.ready && !session) setSession(createScenarioSession(marketCase, live));
  }, [marketCase, live, session]);
  const view = mode === 'live' ? (source === 'verified' ? verified : session ? scenarioView(session, live) : live) : back;
  function clearCase() {
    setPressureBps(null);
    setMarketCase(null);
    setSession(null);
  }
  function chooseScenario(id, bps = 0) {
    clearCase();
    showPriceChart();
    live.setRunning?.(false);
    if (MARKET_CASES[id]?.replay) {
      setReplayRevision(n => n + 1);
      setModeState(id);
      window.history.replaceState(null, '', deskUrl(id, source));
      return;
    }
    setModeState('live');
    const nextSource = id === 'buy' ? 'verified' : id ? 'simulated' : source;
    setSourceState(nextSource);
    const url = new URL(deskUrl('live', nextSource), window.location.origin);
    if (id === 'buy') url.searchParams.set('view', 'pressure');
    window.history.replaceState(null, '', url);
    if (id === 'buy') {
      setBaseline(null);
      setPressureQuote(null);
      setPressureBps(bps);
      setBuySelection(previous => previous + 1);
    }
    else if (id) setMarketCase(id);
  }
  const baseConfig = MODES[mode];
  const config = mode === 'live' ? { ...baseConfig, ...(source === 'verified' ? VERIFIED_SOURCE : SIMULATED_SOURCE) } : baseConfig;
  const payoff = mode === 'live' && source === 'simulated' && live.ready && tab === 'payoff';
  const positionTab = mode === 'live' && source === 'simulated' && live.ready && tab === 'position';
  const saucerswapTab = mode === 'live' && source === 'simulated' && live.ready && tab === 'saucerswap';
  const deskTab = mode === 'live' && source === 'simulated' && live.ready && tab === 'desk';
  const funded = mode === 'live' && live.ready ? fundedSummary(live.chain?.robinhoodPosition) : null;
  const fundedDesk = mode === 'live' && live.ready ? fundedDeskSummary(live.chain?.fundedDesk) : null;
  const deployed = payoff ? live.shown.venues.filter((venue) => positionValue(venue.position, live.shown.price) > 1) : [];
  const hourlyVol = marketCase ? session?.run.steps.at(-1)?.vol : live.hourlyVol;
  const paying = view.flow?.kind === 'pay' || view.flow?.kind === 'data';

  return <main className={`desk3 ${fonts}${view.verified ? ' verified-mode' : ''}`}>
    <section className={'world' + (marketCase || pressureBps != null ? ' with-scenario' : '') + (focus ? ` focus focus-${focus}` : '')}>
      {worker && <WorkerLog key={worker} actor={worker} onClose={() => setWorker(null)} />}
      {view.ready ? <Scene view={view} focus={focus === 'chart' ? null : focus}>
        {AGENTS.map((agent) => { const speaking = view.active === agent.id || (view.pending && agent.id === 'Owner'); const to = view.flow?.from === agent.id ? view.flow.to : null;
          const actor = agent.id === 'Quant' ? 'Quant engine' : agent.id;
          const Tag = actor === 'Owner' ? 'div' : 'button';
          return <Tag key={agent.id} {...(actor === 'Owner' ? {} : { type: 'button', 'aria-label': actor + ' worker log', 'aria-haspopup': 'dialog', onClick: () => setWorker(actor) })} data-anchor={`agent:${agent.id}`} className={`tag3 agent ${agent.tone}${speaking ? ' on' : ''}`}>
            <b>{agent.label}</b><small>{agent.role}</small>
            {speaking && view.latest[agent.id] && <p>{to && <i>to {to === 'all' ? 'everyone' : to === 'Owner' ? 'you' : to}</i>}{view.latest[agent.id]}</p>}</Tag>; })}
        <div data-anchor="agent:Hub" className="tag3 agent hub"><b><img src="/logos/hedera.svg" alt="" />Hedera HCS</b><small>{view.verified ? `${view.hubMessages ?? 0} verified events` : mode === 'live' && live.chain?.messages ? `${live.chain.messages.count + (live.chain.decisions?.count ?? 0)} messages on testnet` : 'message record'}</small></div>
        <div data-anchor="agent:Data" className={'tag3 agent data' + (paying ? ' on' : '')}><b>Data service</b>
          <small>{paying ? (view.flow.kind === 'pay' ? `x402 · paying ${view.flow.amount} ℏ` : 'x402 · paid, reading delivered')
            : view.verified ? `x402 · ${Number(view.spent ?? 0).toFixed(4)}${view.budget ? ` of ${view.budget}` : ''} ℏ verified`
              : mode === 'live' ? `x402 · ${live.spent.toFixed(3)} of ${live.budget} ℏ spent` : 'x402 · paid per reading'}</small></div>
        <div className="venue-labels">{view.venues.map((venue) => <div key={venue.id} data-anchor={`venue:${venue.id}`} data-align="above" className={`tag3 venue${venue.value < 1 && !view.verified ? ' empty' : ''}${view.capital?.venues?.includes(venue.id) ? ' on' : ''}`} style={{ '--venue': VENUE_COLOR[venue.id] }}>
          <span><img src={venue.logo} alt="" /><b>{venue.name}</b></span>
          {view.verified ? <BalanceLines balances={venue.balances} /> : <strong>{venue.valueText ?? money(venue.value)}</strong>}
          <small>{venue.value < 1 && !view.verified ? (venue.idleNote ?? 'nothing deployed') : venue.range}</small></div>)}
        <div data-anchor="venue:vault" data-align="above" className={'tag3 venue vault' + (view.capital && (view.capital.venues.includes('vault') || ['toVault', 'fromVault'].includes(view.capital.direction)) ? ' on' : '')}>
          <span><b>Vault</b></span>{view.verified ? <BalanceLines balances={view.idleHoldings.balances} /> : <strong>{money(view.vault)}</strong>}
          <small>{view.verified ? view.idleHoldings.range : `idle · total ${money(view.total)}`}</small></div></div>
      </Scene> : <p className="wait">{mode === 'live' ? (source === 'verified' ? 'Reading the verified testnet position and owner-scoped ledger…' : 'Reading the live price… The price source limits requests; this can take up to a minute.') : 'Loading the recorded run…'}</p>}

      <header ref={headerRef} className="hud top">
        <Logo size={24} />
        <nav className="modes" aria-label="Mode">{Object.entries(MODES).map(([id, item]) => <button type="button" key={id} className={mode === id ? 'on' : ''} onClick={() => setMode(id)}>{id === 'live' && <i className="livedot" aria-hidden="true" />}{item.short}</button>)}</nav>
        {mode === 'live' && <div className="modes small source" role="group" aria-label="Desk source">
          <button type="button" data-testid="source-verified" title="Verified testnet" className={source === 'verified' ? 'on' : ''} onClick={() => setSource('verified')}>Verified</button>
          <button type="button" data-testid="source-simulated" title="Simulation" className={source === 'simulated' ? 'on' : ''} onClick={() => setSource('simulated')}>Simulated</button>
        </div>}
        <div className="event"><span className={'flag ' + (mode === 'live' && source === 'simulated' ? 'live' : mode === 'live' ? 'verified' : 'rec')}>{config.tag}</span>{mode === 'live' ? <select className="asset" value={assetId} onChange={(event) => chooseAsset(event.target.value)} aria-label="Asset">{Object.values(ASSETS).map((item) => <option key={item.id} value={item.id}>{item.pair}</option>)}</select> : <b>{config.title}</b>}<small>{config.sub}</small></div>
        <select className="setup worker-picker" aria-label="Open worker log" value="" onChange={event => setWorker(event.target.value)}>
          <option value="" disabled>Worker logs</option>
          {AGENTS.filter(agent => agent.id !== 'Owner').map(agent => <option key={agent.id} value={agent.id === 'Quant' ? 'Quant engine' : agent.id}>{agent.label}</option>)}
        </select>
        <a className="setup" href="/onboard">Setup</a>
        <a className="setup" href="/vault">Vault</a>
        <PoweredByHedera />
      </header>

      {view.ready && !focus && <>
        <button type="button" className="zone agents" onClick={() => setFocus('agents')} aria-label="Expand the agents"><span>Expand</span></button>
        <button type="button" className="zone venues" onClick={() => setFocus('venues')} aria-label="Expand the venues"><span>Expand</span></button>
      </>}
      {view.ready && focus && <button type="button" className="backdrop" onClick={() => setFocus(null)} aria-label="Back to the full desk" />}
      {view.ready && focus && <button type="button" className="back" onClick={() => setFocus(null)}>← Back</button>}
      {(view.ready || pressureBps != null) && <div className="chartdock" onClick={(event) => { if (!focus && !view.verified && !['position', 'saucerswap', 'desk'].includes(tab) && !event.target.closest('button, .mm-info, input, a')) setFocus('chart'); }}>
        {mode === 'live' && source === 'simulated' && !marketCase && pressureBps == null && <div className="modes small"><button type="button" className={tab === 'price' ? 'on' : ''} onClick={() => setTab('price')}>Price and ranges</button>
          <button type="button" className={tab === 'payoff' ? 'on' : ''} onClick={() => setTab('payoff')}>Payoff</button>
          <button type="button" className={tab === 'position' ? 'on' : ''} onClick={() => setTab('position')} data-testid="funded-tab">Funded USDG/TSLA</button>
          <button type="button" className={tab === 'saucerswap' ? 'on' : ''} onClick={() => setTab('saucerswap')} data-testid="saucerswap-tab">Funded SaucerSwap</button>
          <button type="button" className={tab === 'desk' ? 'on' : ''} onClick={() => setTab('desk')} data-testid="funded-desk-tab">Funded desk</button></div>}
        {view.verified && <div className="modes small verified-tabs" role="tablist" aria-label="Verified testnet evidence"
          onClick={event => {
            if (pressureBps != null && event.target.closest('button')) {
              setPressureBps(null);
              window.history.replaceState(null, '', deskUrl('live', 'verified'));
            }
          }}>
          <button type="button" role="tab" aria-selected={pressureBps == null && vtab === 'position'} className={vtab === 'position' ? 'on' : ''} onClick={() => setVtab('position')} data-testid="verified-tab-position">Position</button>
          <button type="button" role="tab" aria-selected={pressureBps == null && vtab === 'saucerswap'} className={vtab === 'saucerswap' ? 'on' : ''} onClick={() => setVtab('saucerswap')}>SaucerSwap</button>
          <button type="button" role="tab" aria-selected={pressureBps == null && vtab === 'desk'} className={vtab === 'desk' ? 'on' : ''} onClick={() => setVtab('desk')}>Funded desk</button>
          <button type="button" role="tab" aria-selected={pressureBps == null && vtab === 'activity'} className={vtab === 'activity' ? 'on' : ''} onClick={() => setVtab('activity')} data-testid="verified-tab-activity">Activity</button>
          <button type="button" role="tab" aria-selected={pressureBps == null && vtab === 'exposure'} className={vtab === 'exposure' ? 'on' : ''} onClick={() => setVtab('exposure')} data-testid="verified-tab-exposure">Exposure</button>
          <button type="button" role="tab" aria-selected={pressureBps == null && vtab === 'shift'} className={vtab === 'shift' ? 'on' : ''} onClick={() => setVtab('shift')} data-testid="verified-tab-shift">Venue shift</button>
          <button type="button" role="tab" aria-selected={pressureBps == null && vtab === 'vault'} className={vtab === 'vault' ? 'on' : ''} onClick={() => setVtab('vault')} data-testid="verified-tab-vault">Owner / vault</button>
          <button type="button" role="tab" aria-selected={pressureBps == null && vtab === 'decision'} className={vtab === 'decision' ? 'on' : ''} onClick={() => setVtab('decision')} data-testid="verified-tab-decision">Decision</button>
          <button type="button" role="tab" aria-selected={pressureBps == null && vtab === 'code'} className={vtab === 'code' ? 'on' : ''} onClick={() => setVtab('code')} data-testid="verified-tab-code">Quant code</button>
        </div>}
        {pressureBps != null ? <PressureChart baseline={baseline} quote={pressureQuote} trade={pressureTrade} /> : view.verified ? (vtab === 'saucerswap' ? <SaucerswapPosition position={view.chain?.saucerswapPosition} error={view.error} />
          : vtab === 'desk' ? <FundedDesk desk={view.chain?.fundedDesk} />
          : vtab === 'activity' ? <VerifiedActivity events={view.events} producers={view.liveStatus?.producers ?? {}} budget={view.liveStatus?.budget ?? null} observedAt={view.observedAt} source={view.liveStatus?.source ?? 'hedera-mirror-node'} connection={view.connection} />
          : vtab === 'exposure' ? <ExposurePanel exposure={view.exposure} />
            : vtab === 'shift' ? <ShiftPanel shifts={view.shifts} />
              : vtab === 'vault' ? <VaultPanel vault={view.vaultState ? { ...view.vaultState, error: view.vaultState?.live ? null : view.snapshot?.source?.vault?.error } : null} draft={loadSetup()} />
                : vtab === 'decision' ? <DecisionPanel owner={view.snapshot?.owner} vault={view.snapshot?.vault} />
                  : vtab === 'code' ? <ScoringPanel scoring={view.scoring} />
                    : <FundedPosition position={view.position} error={view.error} />)
          : positionTab ? <FundedPosition position={live.chain?.robinhoodPosition} />
            : saucerswapTab ? <SaucerswapPosition position={live.chain?.saucerswapPosition} />
              : deskTab ? <FundedDesk desk={live.chain?.fundedDesk} />
                : payoff ? <PayoffChart curve={payoffCurve(live.shown)} price={live.shown.price} lower={deployed.length ? Math.min(...deployed.map(({ position }) => position.lower)) : 0}
              upper={deployed.length ? Math.max(...deployed.map(({ position }) => position.upper)) : 0} breakEven={live.econ.breakEven} hourlyVol={live.hourlyVol} fees={live.econ.fees} loss={live.econ.lvr} />
              : <PriceChart {...view.chart} />}
      </div>}

      <footer ref={footerRef} className="hud bottom">
        <div className="scenario-volatility">
          <ScenarioPicker value={mode !== 'live' ? mode : marketCase ?? (pressureBps != null ? 'buy' : '')}
            onChange={chooseScenario} autoFocus={initialView === 'scenarios'} />
          {mode === 'live' && source === 'simulated' && <span className="dial">
            {marketCase ? 'Modeled hourly volatility' : 'Hourly volatility'} <b>{Number.isFinite(hourlyVol) ? pct(hourlyVol, 2) : '—'}</b>
          </span>}
        </div>
        {view.ready && <>{view.verified ? <>
          <button type="button" className="stat funded-stat" onClick={() => { setPressureBps(null); setVtab('desk'); }}>
            {fundedDeskSummary(view.chain?.fundedDesk).text}
          </button>
          <span className="stat live"><i className="livedot" aria-hidden="true" />Verified testnet <b>{view.position?.network?.name ?? 'Robinhood Chain'}</b> · {view.position?.asOf?.block ? `block ${view.position.asOf.block}` : 'position read unavailable'} · observed {view.observedAt ? stamp(view.observedAt) : 'unavailable'}</span>
          <span className={'stat ' + (view.status === 'verified position' ? '' : 'loss')}>Owner <b>{view.snapshot?.owner ?? 'not read'}</b> · vault <b>{view.snapshot?.vault ?? 'not read'}</b> · <SourceBadge descriptor={view.source?.chain} label={view.status} /></span>
          <button type="button" className="play" onClick={() => view.setPaused(!view.paused)} data-testid="playback-toggle">{view.paused ? 'Resume playback' : 'Pause playback'}</button>
          <a className="stat" href="/vault">Vault controls · revoke execution ↗</a>
        </> : marketCase ? <span className="dial">Simulated · {MARKET_CASES[marketCase].name}</span> : mode === 'live' ? <>
          {live.chain?.pool && <span className="stat live"><i className="livedot" aria-hidden="true" />{assetOf(assetId).symbol} <b>{live.market.price.toFixed(2)}</b> · last trade {live.priceAge < 1 ? 'under a minute' : `${live.priceAge} min`} ago · pool volume 1h <b>${money(live.chain.pool.volume1h)}</b></span>}
          <span className="stat">Fees <b>{money(live.econ.fees, 1)}</b>/h · expected loss <b className="loss">{money(live.econ.lvr, 1)}</b>/h · break-even {pct(live.econ.breakEven, 2)}</span>
          <button type="button" className={'stat funded-stat ' + (funded?.tone ?? '')} onClick={() => setTab('position')} data-testid="funded-summary" title="Open the funded USDG/TSLA testnet report">
            <i className="livedot" aria-hidden="true" />{funded?.text ?? 'Funded USDG/TSLA · reading position'}
          </button>
          <button type="button" className={'stat funded-stat ' + (fundedDesk?.tone ?? '')} onClick={() => setTab('desk')} data-testid="funded-desk-summary" title="Open the live funded desk total">
            <i className="livedot" aria-hidden="true" />{fundedDesk?.text ?? 'Funded desk · reading live positions'}
          </button>
        </> : <>
          <button type="button" className="play" onClick={() => back.send(back.playing ? 'pause' : 'play')}>{back.playing ? 'Pause' : 'Play'}</button>
          <input className="scrub" type="range" min="0" max={back.length - 1} value={back.index} onChange={(event) => back.setIndex(Number(event.target.value))} aria-label="Timeline" />
          <time>{stamp(back.now)} UTC</time>
        </>}
        <Info side="up">{view.note}</Info></>}
      </footer>
    </section>
    {pressureBps != null ? <BuyPressure key={buySelection} initialBps={pressureBps} baseline={baseline} setBaseline={setBaseline}
      quote={pressureQuote} setQuote={setPressureQuote} onReset={resetShock} trade={pressureTrade} /> : marketCase ? (session ? <ScenarioDesk session={session} update={setSession} live={live} /> :
        <section className="scenario-workspace"><p role="status">Waiting for an opening price from the selected asset’s feed.</p></section>) :
    <Chat title="MakerMind desk" sub={view.verified ? 'Verified testnet view: the position, activity, exposure and venue shift come from public reads. Playback can pause; only the owner can revoke execution on the vault.' : mode === 'live' ? 'Type a guardrail or an approval rule, for example: "conservative", "ask me before hedges", "max 30% per action", "try a 3% price shock", "pause". The desk understands a fixed set of phrases.' : 'A recorded run. The agents replay the decisions they made on this event. Type play, pause or 2×.'}
      messages={view.messages ?? []} chips={view.chips ?? []} onSend={view.send ?? (() => {})}
      placeholder={view.verified ? 'pause · resume · refresh · vault' : mode === 'live' ? (view.pending ? 'Approve or reject…' : 'Tell the desk what to do…') : 'play · pause · 2×'} />}
  </main>;
}
