'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import identities from '../../../decision/fixtures/hedera-live-agent-identities.json';
import Scene, { VENUE_COLOR } from './scene';
import { useMarketReading } from './market-reading';
import { PriceChart } from './chart';
import { FundedDesk, FundedPosition, SaucerswapPosition, fundedDeskSummary, fundedSummary, verifiedHoldings } from './position';
import { ExposurePanel, ScoringPanel, ShiftPanel, SourceBadge, VaultPanel, VerifiedActivity } from './verified-panels';
import WorkerLog from './worker-log';
import ScenarioReview from './scenario-review';
import ScenarioPicker from './scenario-picker';
import ScenarioDesk, { createScenarioSession, scenarioChart } from './scenario-desk';
import { MARKET_CASES } from '../../lib/market-scenarios';
import { usePressureTrade, PressureChart } from './pressure-trade';
import { BuyPressure } from './market-pressure';
import LiveDecision from './live-decision';
import { DecisionPanel } from './decision-panel';
import { Info, Logo, PoweredByHedera, fonts } from '../brand';
import { loadSetup } from '../../lib/intent';
import { ASSETS, assetOf } from '../../lib/assets';
import { dedupeActivity, eventMessage, paymentSpend, validActivityEvent } from '../../lib/activity';
import { VENUES } from '../../lib/desk-engine';

const VERIFIED_TABS = { price: 'Market price', 'live-decision': 'Live decision', position: 'Uniswap position', saucerswap: 'SaucerSwap', desk: 'Funded desk', activity: 'Activity',
  exposure: 'Exposure', shift: 'Venue shift', decision: 'Decision', code: 'Quant code' };

const TAB_HELP = {
  price: 'The reference market price the agents watch.',
  'live-decision': 'Start here. The agents deciding right now on a live quote: three model votes, the risk check and the outcome.',
  position: 'The funded Uniswap position on Robinhood Chain testnet, read from the chain.',
  saucerswap: 'The funded SaucerSwap position on Hedera testnet, read from the chain.',
  desk: 'Everything deployed, by venue, with fees and costs.',
  activity: 'Each agent message and receipt, grouped by decision.',
  exposure: 'The shared risk budget the venues draw from.',
  shift: 'Capital moved from one venue to another, with both receipts.',
  decision: 'Recorded decisions for this vault, from proposal to settlement receipt.',
  code: 'The fingerprint of the scoring code, so scores can be reproduced.',
};

const MODES = {
  live: { short: 'Live', sub: 'Funded testnet positions', tag: 'VERIFIED' },
  depeg: { short: 'USDC depeg', title: 'USDC depeg', sub: '10–13 March 2023 · recorded data, simulated fills', tag: 'BACKTEST', venue: 'uniswap', chain: 'Ethereum · recorded pool', digits: 4 },
  hims: { short: 'HIMS squeeze', title: 'HIMS weekend squeeze', sub: '29 Aug – 1 Sep 2026 · recorded data, simulated fills', tag: 'BACKTEST', venue: 'robinhood', chain: 'Robinhood Chain · recorded pool', digits: 2 },
};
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

function Chat({ title, sub, messages, chips, onSend, placeholder, children }) {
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
    {children}
    <div className="chips">{chips.map((chip) => <button type="button" key={chip.label} className={chip.tone ?? ''} onClick={() => onSend(chip.send ?? chip.label)}>{chip.label}</button>)}</div>
    <form onSubmit={submit}>
      <input value={text} onChange={(event) => setText(event.target.value)} placeholder={placeholder} aria-label="Message the desk" />
      <button type="submit" aria-label="Send">↑</button>
    </form>
  </aside>;
}

// ---------------------------------------------------------------- live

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
    if (/^(pause|stop)\b/.test(text)) { setPaused(true); return reply('Visual playback paused. The agents keep their permissions; pausing only stops the animation.'); }
    if (/^(resume|play)\b/.test(text)) { setPaused(false); return reply('Visual playback resumed.'); }
    if (/refresh|reload/.test(text)) { setRefreshKey((value) => value + 1); return reply('Refreshing the verified snapshot. Existing receipts keep their original timestamps.'); }
    if (/revoke|withdraw/.test(text)) return reply('Revoking the executor and withdrawing are actions only the owner can sign. Pausing this playback cannot move or revoke capital.');
    return reply('The verified view reads public testnet state. Try "pause" (playback), "resume" or "refresh".');
  };

  if (!enabled) return { ready: false, send, messages, events };
  const position = snapshot?.position ?? null;
  const funded = fundedSummary(position);
  const holdings = verifiedHoldings(snapshot, error);
  const source = snapshot?.source ?? {};
  const observedAt = source.chain?.observedAt ?? snapshot?.observedAt ?? null;
  const loading = !snapshot && !error;
  const status = loading ? 'loading' : position?.status === 'unavailable' || !position ? 'read unavailable'
    : position.status === 'cached' || position.stale ? 'cached snapshot'
      : position.status === 'empty' ? 'no liquidity' : 'verified position';
  const hubMessages = liveStatus?.events ?? events.length;
  const note = `VERIFIED TESTNET · owner ${snapshot?.owner ?? (loading ? 'loading' : 'unavailable')} · vault ${snapshot?.vault ?? (loading ? 'loading' : 'unavailable')} · ${status} · observed ${observedAt ? stamp(observedAt) : 'unavailable'} · source ${source.chain?.source ?? 'unavailable'}`;
  return {
    ready: true, verified: true, send, messages, active, latest, flow, capital: null, pending: null, running: false, dial: null,
    hourlyVol: null, econ: null, market: null, chain: snapshot?.chain ?? null, priceAge: null, spent: spend.current, budget: cap.current,
    setDial: () => {}, setRunning: () => {}, decide: () => {},
    position, funded, snapshot, events, paused, setPaused, connection, error, liveStatus, note, loading,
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
        const review = eventMessage({ type: 'risk.verdict', actor: 'Risk Officer',
          payload: { status: event.risk.verdict, reason: event.risk.reason, action: 'the proposal' } });
        rows.push({ id: `${order}r`, at: at + 1, actor: 'Risk Officer', ...review });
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
  const proposal = run.events.findLast(e => e.analyst && Date.parse(e.at) <= now);
  const fill = proposal && run.events.find(e => e.id === proposal.analyst.id && e.status === 'FILLED' && Date.parse(e.at) <= now);
  const nextEvent = run.events.find(e => e.analyst && Date.parse(e.at) > now);
  const nextIndex = nextEvent ? run.series.findIndex(row => row[0] >= Date.parse(nextEvent.at)) : -1;
  const result = run.strategies;
  return {
    strategies: result, riskHoldout: run.riskHoldout,
    reviewInput: { scenario: mode, asset: mode === 'depeg' ? 'USDC' : 'HIMS', action: proposal?.analyst.terms.type.toLowerCase() ?? 'keep',
      status: proposal?.risk.verdict === 'VETO' ? 'vetoed' : fill ? 'filled' : proposal ? 'approved' : 'waiting',
      step: index, time: now, price: point[2], value, hold: point[3], targetBps: proposal?.analyst.terms.reduceBps ?? proposal?.analyst.terms.targetBaseBps },
    nextIndex,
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

export default function Desk({ registrations, initialMode, initialScenario, initialAsset, initialView, mainnetAudit = false, scaffoldReplay = false, guestReplay = false }) {
  const [mode, setModeState] = useState(typeof initialMode === 'string' && Object.hasOwn(MODES, initialMode) ? initialMode : 'live');
  const [worker, setWorker] = useState(null);
  const [vtab, setVtab] = useState(initialView === 'funded' ? 'desk' : Object.hasOwn(VERIFIED_TABS, initialView) ? initialView : initialMode === 'verified' ? 'position' : 'price');
  const [focus, setFocus] = useState(null);     // null shows all three; 'chart', 'venues' or 'agents' fills the space
  useEffect(() => { const onKey = (event) => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) setFocus(null); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, []);
  const deskUrl = (nextMode = mode) => nextMode === 'live' ? '/desk' : '/desk?mode=' + nextMode + (guestReplay ? '&demo=1' : '');
  const setMode = next => { clearCase(); setModeState(next); window.history.replaceState(null, '', deskUrl(next)); };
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
    if (marketCase) url.searchParams.set('scenario', marketCase);
    else if (pressureBps != null) url.searchParams.set('view', 'pressure');
    else if (mode === 'live' && vtab === 'desk') url.searchParams.set('view', 'funded');
    else if (mode === 'live' && vtab === 'position') url.searchParams.set('view', 'position');
    window.location.href = url.href;
  };
  const [pressureBps, setPressureBps] = useState(mode === 'live' && initialView === 'pressure' ? 0 : null);
  const [marketCase, setMarketCase] = useState(mode === 'live' && initialView !== 'pressure' && Object.hasOwn(MARKET_CASES, initialScenario) && MARKET_CASES[initialScenario].moves ? initialScenario : null);
  const [session, setSession] = useState(null);
  const headerRef = useRef(null);
  const tourRef = useRef(null);
  const tour = (go) => { go(); if (tourRef.current) tourRef.current.open = false; };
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
  const reference = useMarketReading(mode === 'live' && pressureBps == null && (vtab === 'price' || !!marketCase), assetId);
  function resetShock() {
    setPressureQuote(null);
    setBaseline(null);
  }
  const verified = useVerified(mode === 'live', assetId);
  const [replayRevision, setReplayRevision] = useState(0);
  const back = useBacktest(mode, replayRevision);
  useEffect(() => {
    if (marketCase && reference.market && !session) {
      setSession(createScenarioSession(marketCase, reference.market, reference.chart, loadSetup()));
    }
  }, [marketCase, reference, session]);
  const view = mode === 'live' ? verified : back;
  const scope = mode === 'live' ? verified.snapshot : null;
  const registered = registrations?.find(row => row.owner === scope?.owner && row.vault === scope?.vault);
  const archived = registrations != null && scope?.owner === '0.0.11720073' && ['0.0.11721019', '0.0.11721194'].includes(scope.vault);
  const roleIds = registered ? { Analyst: registered.analyst, 'Risk Officer': registered.risk, Executor: registered.executor } : {};
  const identityFor = actor => registered ? (roleIds[actor] ? { account: roleIds[actor] } : null)
    : archived ? identities.agents[actor] : null;
  function clearCase() {
    setPressureBps(null);
    setMarketCase(null);
    setSession(null);
  }
  function chooseScenario(id, bps = 0) {
    clearCase();
    setVtab('price');
    setFocus(null);
    if (MARKET_CASES[id]?.replay) {
      setReplayRevision(n => n + 1);
      setModeState(id);
      window.history.replaceState(null, '', deskUrl(id));
      return;
    }
    setModeState('live');
    const url = new URL('/desk', window.location.origin);
    url.searchParams.set('asset', assetId);
    if (id === 'buy') url.searchParams.set('view', 'pressure');
    else if (id) url.searchParams.set('scenario', id);
    window.history.replaceState(null, '', url);
    if (id === 'buy') {
      setBaseline(null);
      setPressureQuote(null);
      setPressureBps(bps);
      setBuySelection(previous => previous + 1);
    }
    else if (id) setMarketCase(id);
  }
  function selectTab(next) {
    clearCase();
    setVtab(next);
    const url = new URL('/desk', window.location.origin);
    url.searchParams.set('asset', assetId);
    if (next !== 'price') url.searchParams.set('view', next === 'desk' ? 'funded' : next);
    window.history.replaceState(null, '', url);
  }
  const config = MODES[mode];
  const hourlyVol = marketCase ? session?.run.steps.at(-1)?.vol : reference.market?.hourlyVol;
  const paying = view.flow?.kind === 'pay' || view.flow?.kind === 'data';

  return <main className={`desk3 ${fonts}${view.verified ? ' verified-mode' : ''}`}>
    <section className={'world' + (marketCase || pressureBps != null ? ' with-scenario' : '') + (focus ? ` focus focus-${focus}` : '')}>
      {worker && <WorkerLog key={worker + ':' + (scope?.owner ?? '') + ':' + (scope?.vault ?? '')} actor={worker} identity={identityFor(worker)} onClose={() => setWorker(null)} />}
      {view.ready ? <Scene view={view} focus={focus === 'chart' ? null : focus}>
        {AGENTS.map((agent) => { const speaking = view.active === agent.id || (view.pending && agent.id === 'Owner'); const to = view.flow?.from === agent.id ? view.flow.to : null;
          const actor = agent.id === 'Quant' ? 'Quant engine' : agent.id;
          const identity = identityFor(actor);
          const Tag = actor === 'Owner' || scaffoldReplay ? 'div' : 'button';
          return <Tag key={agent.id} {...(Tag === 'div' ? {} : { type: 'button', 'aria-label': actor + ' worker log', 'aria-haspopup': 'dialog', onClick: () => setWorker(actor) })} data-anchor={`agent:${agent.id}`} className={`tag3 agent ${agent.tone}${speaking ? ' on' : ''}`}>
            <b>{agent.label}</b><small>{agent.role}</small>
            {mode === 'live' && (identity ? <small>{identity.account}</small> : scope && ['Analyst', 'Risk Officer'].includes(actor) && <small>{registrations === null ? 'Registry unavailable' : 'Setup pending'}</small>)}
            {speaking && view.latest[agent.id] && <p>{to && <i>to {to === 'all' ? 'everyone' : to === 'Owner' ? 'you' : to}</i>}{view.latest[agent.id]}</p>}</Tag>; })}
        <div data-anchor="agent:Hub" className="tag3 agent hub"><b><img src="/logos/hedera.svg" alt="" />Hedera HCS</b><small>{view.verified ? `${view.hubMessages ?? 0} verified events` : 'message record'}</small>{registered && <small>{registered.topic}</small>}</div>
        <div data-anchor="agent:Data" className={'tag3 agent data' + (paying ? ' on' : '')}><b>Data service</b>
          <small>{paying ? (view.flow.kind === 'pay' ? `x402 · paying ${view.flow.amount} ℏ` : 'x402 · paid, reading delivered')
            : view.verified ? `x402 · ${Number(view.spent ?? 0).toFixed(4)}${view.budget ? ` of ${view.budget}` : ''} ℏ verified`
              : 'x402 · paid per reading'}</small></div>
        <div className="venue-labels">{view.venues.map((venue) => <div key={venue.id} data-anchor={`venue:${venue.id}`} data-align="above" className={`tag3 venue${venue.value < 1 && !view.verified ? ' empty' : ''}${view.capital?.venues?.includes(venue.id) ? ' on' : ''}`} style={{ '--venue': VENUE_COLOR[venue.id] }}>
          <span><img src={venue.logo} alt="" /><b>{venue.name}</b></span>
          {view.verified ? <BalanceLines balances={venue.balances} /> : <strong>{venue.valueText ?? money(venue.value)}</strong>}
          <small>{venue.value < 1 && !view.verified ? (venue.idleNote ?? 'nothing deployed') : venue.range}</small></div>)}
        <div data-anchor="venue:vault" data-align="above" className={'tag3 venue vault' + (view.capital && (view.capital.venues.includes('vault') || ['toVault', 'fromVault'].includes(view.capital.direction)) ? ' on' : '')}>
          <span><b>Vault</b></span>{view.verified ? <BalanceLines balances={view.idleHoldings.balances} /> : <strong>{money(view.vault)}</strong>}
          <small>{view.verified ? view.idleHoldings.range : `idle · total ${money(view.total)}`}</small></div></div>
      </Scene> : <p className="wait">{mode === 'live' ? 'Loading the verified testnet position…' : 'Loading the recorded run…'}</p>}

      <header ref={headerRef} className="hud top">
        <Logo size={24} />
        <nav className="modes" aria-label="Mode">{scaffoldReplay && <a className="setup" href={guestReplay ? '/wallet' : '/desk'}>{guestReplay ? 'Set up my desk' : 'My desk'}</a>}{Object.entries(MODES).filter(([id]) => !scaffoldReplay || id !== 'live').map(([id, item]) => <button type="button" key={id} className={mode === id ? 'on' : ''} onClick={() => setMode(id)}>{id === 'live' && <i className="livedot" aria-hidden="true" />}{item.short}</button>)}</nav>
        <div className="event"><span className={'flag ' + (mode === 'live' ? 'verified' : 'rec')}>{config.tag}</span>{mode === 'live' ? <select className="asset" value={assetId} onChange={(event) => chooseAsset(event.target.value)} aria-label="Asset">{Object.values(ASSETS).map((item) => <option key={item.id} value={item.id}>{item.pair}</option>)}</select> : <b>{config.title}</b>}<small>{config.sub}</small></div>
        {!scaffoldReplay && <details className="tour" ref={tourRef}>
          <summary>Start here</summary>
          <ol aria-label="Three-minute tour">
            <li><button type="button" onClick={() => tour(() => { if (mode !== 'live') setMode('live'); selectTab('live-decision'); })}>Agents deciding now<small>Live quote, three model votes and the risk check</small></button></li>
            <li><a href="/demo#receipts">Settled run<small>A reduction the agents settled, with four receipts</small></a></li>
            <li><button type="button" onClick={() => tour(() => setMode('depeg'))}>2023 crash replay<small>The desk against the March 2023 stablecoin depeg. Press Play</small></button></li>
          </ol>
        </details>}
        {!scaffoldReplay && <select className="setup worker-picker" aria-label="Open worker log" value="" onChange={event => setWorker(event.target.value)}>
          <option value="" disabled>Worker logs</option>
          {AGENTS.filter(agent => agent.id !== 'Owner').map(agent => <option key={agent.id} value={agent.id === 'Quant' ? 'Quant engine' : agent.id}>{agent.label}</option>)}
        </select>}
        <PoweredByHedera />
      </header>

      {view.ready && !focus && <>
        <button type="button" className="zone agents" onClick={() => setFocus('agents')} aria-label="Expand the agents"><span>Expand</span></button>
        <button type="button" className="zone venues" onClick={() => setFocus('venues')} aria-label="Expand the venues"><span>Expand</span></button>
      </>}
      {view.ready && focus && <button type="button" className="backdrop" onClick={() => setFocus(null)} aria-label="Back to the full desk" />}
      {view.ready && focus && <button type="button" className="back" onClick={() => setFocus(null)}>← Back</button>}
      {view.ready && <div className="chartdock" onClick={event => {
        if (!focus && window.matchMedia('(min-width: 901px)').matches && event.target.closest('figure.chartcard, .desk-live-decision')
          && !event.target.closest('button, a, input, select, label, summary, .mm-info')) setFocus('chart');
      }}>
        {view.verified && <div className="modes small verified-tabs" role="tablist" aria-label="Verified testnet evidence">
          {Object.entries(VERIFIED_TABS).map(([key, label]) => {
            const selected = pressureBps == null && !marketCase && vtab === key;
            return <button key={key} type="button" role="tab" aria-selected={selected} className={(selected ? 'on' : '') + (key === 'live-decision' ? ' first' : '')}
              title={TAB_HELP[key]} onClick={() => selectTab(key)} data-testid={'verified-tab-' + key}>{label}</button>;
          })}
        </div>}
        {pressureBps != null ? <PressureChart baseline={baseline} quote={pressureQuote} trade={pressureTrade} /> : marketCase && session ? <PriceChart {...scenarioChart(session)} />
          : view.verified && (marketCase || vtab === 'price') ? (reference.chart ? <div className="reference-chart"><PriceChart {...reference.chart} />
            <small>{reference.market.source || assetOf(assetId).candles.source} · {reference.market.stale || reference.error ? 'Cached' : 'Observed'} {stamp(reference.market.at)} UTC</small></div>
            : <p className="chartcard" role="status">{reference.error || 'Loading the market price…'}</p>)
          : view.verified ? (vtab === 'saucerswap' ? <SaucerswapPosition position={view.chain?.saucerswapPosition} error={view.error} />
          : vtab === 'desk' ? <FundedDesk desk={view.chain?.fundedDesk} onOpenUniswap={() => selectTab('position')} />
          : vtab === 'activity' ? <VerifiedActivity mainnetAudit={mainnetAudit} events={view.events} producers={view.liveStatus?.producers ?? {}} budget={view.liveStatus?.budget ?? null} observedAt={view.observedAt} source={view.liveStatus?.source ?? 'hedera-mirror-node'} connection={view.connection} />
          : vtab === 'exposure' ? <ExposurePanel exposure={view.exposure} />
            : vtab === 'shift' ? <ShiftPanel shifts={view.shifts} />
              : vtab === 'vault' ? <VaultPanel vault={view.vaultState ? { ...view.vaultState, error: view.vaultState?.live ? null : view.snapshot?.source?.vault?.error } : null} draft={loadSetup()} />
                : vtab === 'live-decision' ? <LiveDecision />
                : vtab === 'decision' ? <DecisionPanel owner={view.snapshot?.owner} vault={view.snapshot?.vault} />
                  : vtab === 'code' ? <ScoringPanel scoring={view.scoring} />
                    : <FundedPosition position={view.position} error={view.error} />)
          : <PriceChart {...view.chart} />}
      </div>}

      <footer ref={footerRef} className="hud bottom">
        <div className="scenario-volatility">
          {!scaffoldReplay && <ScenarioPicker value={mode !== 'live' ? mode : marketCase ?? (pressureBps != null ? 'buy' : '')}
            onChange={chooseScenario} autoFocus={initialView === 'scenarios'} />}
          {mode === 'live' && <span className="dial">
            {marketCase ? 'Modeled hourly volatility' : 'Hourly volatility'} <b>{Number.isFinite(hourlyVol) ? pct(hourlyVol, 2) : '—'}</b>
          </span>}
        </div>
        {view.ready && <>{view.verified ? <>
          <button type="button" className="stat funded-stat" data-testid="funded-desk-summary" onClick={() => selectTab('desk')}>
            {fundedDeskSummary(view.chain?.fundedDesk).text}
          </button>
          <span className="stat live"><i className="livedot" aria-hidden="true" />Verified testnet <b>{view.position?.network?.name ?? 'Robinhood Chain'}</b> · {view.position?.asOf?.block ? `block ${view.position.asOf.block}` : view.loading ? 'loading position…' : 'position read unavailable'}{(view.observedAt || !view.loading) && ` · observed ${view.observedAt ? stamp(view.observedAt) : 'unavailable'}`}</span>
          <span className={'stat ' + (view.status === 'verified position' || view.loading ? '' : 'loss')}>Owner <b>{view.snapshot?.owner ?? (view.loading ? '…' : 'unavailable')}</b> · vault <b>{view.snapshot?.vault ?? (view.loading ? '…' : 'unavailable')}</b> · <SourceBadge descriptor={view.source?.chain} label={view.status} pending={view.loading} /></span>
          <button type="button" className="play" onClick={() => view.setPaused(!view.paused)} data-testid="playback-toggle">{view.paused ? 'Resume playback' : 'Pause playback'}</button>
        </> : <>
          <button type="button" className="play" onClick={() => back.send(back.playing ? 'pause' : 'play')}>{back.playing ? 'Pause' : 'Play'}</button>
          {scaffoldReplay && <a className="setup" href="/execution">Recorded testnet execution</a>}
          {scaffoldReplay && back.nextIndex >= 0 && <button type="button" className="setup" onClick={() => back.setIndex(back.nextIndex)}>Next agent decision</button>}
          <input className="scrub"  type="range" min="0" max={back.length - 1} value={back.index} onChange={(event) => back.setIndex(Number(event.target.value))} aria-label="Timeline" />
          <time>{stamp(back.now)} UTC</time>
        </>}
        <Info side="up">{view.note}</Info></>}
      </footer>
    </section>
    {pressureBps != null ? <BuyPressure key={buySelection} initialBps={pressureBps} baseline={baseline} setBaseline={setBaseline}
      quote={pressureQuote} setQuote={setPressureQuote} onReset={resetShock} trade={pressureTrade} /> : marketCase ? (session ? <ScenarioDesk session={session} update={setSession} assetSymbol={assetOf(assetId).symbol} /> :
        <section className="scenario-workspace"><p role="status">{reference.error || 'Waiting for an opening price from the selected asset’s feed.'}</p></section>) :
    <Chat title="MakerMind desk" sub={view.verified ? 'Verified testnet view: the position, activity, exposure and venue shift come from public reads. Playback can pause; only the owner can revoke execution.' : 'A recorded run. The agents replay the decisions they made on this event. Type play, pause or 2×.'}
      messages={view.messages ?? []} chips={view.chips ?? []} onSend={view.send ?? (() => {})}
      placeholder={view.verified ? 'pause · resume · refresh' : 'play · pause · 2×'}>
      {mode !== 'live' && back.ready && <div className="replay-agents">
        <details className="replay-comparison"><summary>Compare replay outcomes</summary>
          <p>Same starting inventory, price window and cutoff. All values are modeled in USD. Drawdown is measured from each portfolio’s running peak at one-minute marks.</p>
          <div className="comparison-scroll" role="region" aria-label="Replay results" tabIndex={0}><table>
            <thead><tr>{['Strategy', 'Final USD', 'Max drawdown', 'Fees earned', 'Network cost', 'Swap cost'].map(label => <th key={label}>{label}</th>)}</tr></thead>
            <tbody>{Object.entries({ makerMind: 'MakerMind', hold: 'Hold tokens', static: 'Fixed-range LP', rule: 'Rule-based LP' }).map(([id, label]) => {
              const row = back.strategies[id];
              return <tr key={id}><th scope="row">{label}</th><td>{money(row.final.value, 2)}</td><td>{row.maxDrawdownPct.toFixed(2) + '%'}</td>
                <td>{money(row.feeIncome, 2)}</td><td>{money(row.networkCost, 2)}</td><td>{money(row.swapCost, 2)}</td></tr>;
            })}</tbody></table></div>
          <p>Swap cost models execution loss. Data purchases are excluded. Fees and fills use the recorded pool observations and modeled liquidity share.</p>
          {back.riskHoldout && <p><strong>Held-out hedge · March 15–16, 2023.</strong> On the same stablecoin inventory and prices, the rules proposed a sale and finished at {money(back.riskHoldout.values.rules, 2)}. The Risk Officer held because the smaller stress move did not cover costs, finishing at {money(back.riskHoldout.values.riskOfficer, 2)}. This separate hedge replay starts with about $56.</p>}
        </details>
        <b>Agent decisions · recorded replay</b>
        {['Analyst', 'Quant', 'Risk Officer', 'Executor'].map(role => <p key={role}><strong>{role}</strong> · {back.latest[role] ?? 'No event yet at this time.'}</p>)}
        {!scaffoldReplay && back.nextIndex >= 0 && <button type="button" onClick={() => back.setIndex(back.nextIndex)}>Next agent decision</button>}
        {!scaffoldReplay && <ScenarioReview input={back.reviewInput} onReview={() => back.send('pause')} />}
      </div>}
    </Chat>}
  </main>;
}
