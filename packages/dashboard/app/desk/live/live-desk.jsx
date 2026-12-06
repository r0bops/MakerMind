'use client';

// The owner's desk after onboarding: the live price, the payoff of the concentrated-liquidity positions,
// the agents at work, and one control that injects a volatility forecast to show how the desk reacts.
import { useCallback, useEffect, useRef, useState } from 'react';
import Scene, { VENUE_COLOR } from '../scene';
import { PayoffChart, PriceChart } from '../chart';
import { Info, Logo, PoweredByHedera, fonts } from '../../brand';
import { applyRule, loadSetup } from '../../../lib/intent';
import { ASSETS, assetOf } from '../../../lib/assets';
import { ACTION_LABELS, GUARDRAILS, VENUES, createDesk, economics, execute, halfWidthOf, needsOwner, payoffCurve, positionValue, review, routeCosts, runPass, summary } from '../../../lib/desk-engine';

// The on-chain code and the wallet are loaded only when the desk has a real position to act on.
const chain = () => import('../../../lib/desk-actions');

export const AGENTS = [
  { id: 'Analyst', label: 'Analyst', role: 'market and data', tone: 'analyst' },
  { id: 'Quant', label: 'Quant', role: 'scores actions', tone: 'quant' },
  { id: 'Risk Officer', label: 'Risk Officer', role: 'guardrail, veto', tone: 'risk' },
  { id: 'Owner', label: 'You', role: 'owner', tone: 'owner' },
  { id: 'Executor', label: 'Executor', role: 'moves capital', tone: 'executor' },
];
export const TONE = Object.fromEntries(AGENTS.map(({ id, tone }) => [id, tone]));
export const money = (value, digits = 0) => value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const pct = (value, digits = 1) => `${(value * 100).toFixed(digits)}%`;
const clock = (at) => new Date(at).toISOString().slice(11, 19);
export const REPORT = { from: 'Executor', to: 'all', kind: 'info', label: 'SETTLED' };
const STEP_MS = 2100, PASS_MS = 6000;
const BIG_TRADE = -0.025;  // how far a large sell moves the pool price in the big-trade scenario
const FORECAST = 0.03;   // the hourly volatility the quant model agent predicts when the forecast is injected

// What each event says in the chat, and the message it sends across the mesh.
function read(event) {
  const { type, payload, actor } = event;
  const say = (text, flow, extra = {}) => ({ text, flow, ...extra });
  if (type === 'payment.settled') return say(`x402: asked the quant model agent for its volatility forecast, got "402 Payment Required", paid ${payload.amount} ${payload.asset}`,
    { from: 'Analyst', to: 'Data', kind: 'pay', amount: payload.amount, packets: [
      { from: 'Analyst', to: 'Data', label: 'GET /volatility', kind: 'info' },
      { from: 'Data', to: 'Analyst', label: '402 Payment Required', kind: 'veto', delay: 1.5 },
      { from: 'Analyst', to: 'Data', label: `PAY ${payload.amount} ℏ`, kind: 'pay', delay: 3.0 }] }, { hold: 5200 });
  if (type === 'signal') return say(payload.forecast ? `Forecast delivered: hourly volatility ${payload.value}, from the quant model agent` : `Hourly volatility ${payload.value}${payload.source === 'paid' ? ' (paid forecast delivered)' : ' (free estimate)'}`,
    payload.source === 'paid' ? { from: 'Data', to: 'Analyst', kind: 'data', label: `200 OK · σ ${payload.value}` } : null);
  if (type === 'market') return say(payload.text, { from: 'Data', to: 'Analyst', kind: 'data', label: payload.label });
  if (type === 'proposal') return say(payload.task, { from: 'Analyst', to: 'Quant', kind: 'info', label: 'PROPOSAL' });
  if (type === 'score') { const best = payload.options.find(({ chosen }) => chosen) ?? payload.options[0];
    return say(`${best.label}: ${best.score >= 0 ? '+' : ''}${best.score.toFixed(2)} an hour against keeping. ${payload.options.length} actions scored.`, { from: 'Quant', to: 'Risk Officer', kind: 'info', label: 'SCORES' }); }
  if (type === 'route') { const chosen = payload.routes.find(({ id }) => id === payload.chosen);
    return say(`Route: ${chosen.label.toLowerCase()}`, { from: 'Quant', to: 'Risk Officer', kind: 'info', label: 'ROUTE' }); }
  if (type === 'risk.verdict') return payload.status === 'VETO' ? say(`Veto: ${payload.action}. ${payload.reason}`, { from: 'Risk Officer', to: 'Analyst', kind: 'veto', label: 'VETO' }, { veto: true })
    : say(`Approved. ${payload.reason}`, { from: 'Risk Officer', to: 'Owner', kind: 'info', label: 'APPROVED' });
  if (type === 'approval.requested') return say(`Needs your approval: ${payload.action}`, { from: 'Risk Officer', to: 'Owner', kind: 'test', label: 'APPROVE?' }, { ask: true });
  if (type === 'approval.auto') return say('Inside your rules. Approved automatically.', { from: 'Owner', to: 'Executor', kind: 'info', label: 'GO · AUTO' });
  if (type === 'approval.owner') return say(payload.approved ? 'Approved.' : 'Rejected.', payload.approved ? { from: 'Owner', to: 'Executor', kind: 'info', label: 'GO' } : { from: 'Owner', to: 'Analyst', kind: 'veto', label: 'REJECTED' });
  if (type === 'position.changed') return say(payload.change === 'reduce' ? `Withdrew ${payload.removed} of the liquidity from every venue to the vault` : payload.change === 'redeploy' ? 'Redeployed idle funds from the vault into new ranges'
    : `${payload.venue}: range now ${payload.range[0].toFixed(2)} – ${payload.range[1].toFixed(2)}`, REPORT, { capital: { venues: payload.venues, direction: payload.direction ?? 'range' } });
  if (type === 'venue.transfer') return say(`${payload.status === 'IN_TRANSIT' ? 'Moving' : 'Moved'} ${payload.amount} mUSD of liquidity, ${payload.venue}${payload.via ? `, via ${payload.via}` : ''}`, payload.status === 'DELIVERED' ? REPORT : null, { capital: { venues: payload.venues, direction: 'bridge' } });
  if (type === 'hedge.updated') return say(`Hedge settled. Asset share ${payload.beforePct}% → ${payload.afterPct}%.`, REPORT, { capital: { venues: ['vault'], direction: 'hedge' } });
  return actor === 'Executor' || type.startsWith('agent.') ? null : say(payload.text ?? type, null);
}

// Several withdrawals from one position read as one line with every transaction linked.
function grouped(entries) {
  const totals = new Map(); const rest = [];
  for (const entry of entries) {
    if (!entry.withdrew) { rest.push(entry); continue; }
    const sum = totals.get(entry.withdrew) ?? { name: entry.name, usd: 0, asset: 0, links: [] };
    sum.usd += entry.usd; sum.asset += entry.asset; sum.links.push(...entry.links);
    totals.set(entry.withdrew, sum);
  }
  return [...[...totals.values()].map(({ name, usd, asset, links }) => ({ text: `${name}: ${money(usd)} mUSD and ${asset.toFixed(2)} mNVDA taken out of your real position and held in your wallet.`,
    links: links.map((link, index) => ({ ...link, label: links.length > 1 ? `Transaction ${index + 1}` : link.label })) })), ...rest];
}

// The short account of what the desk did after a forecast, taken from the events it produced.
function summarise(story) {
  const of = (type) => story.events.filter((event) => event.type === type);
  const paid = of('payment.settled')[0];
  const vetoes = of('risk.verdict').filter(({ payload }) => payload.status === 'VETO');
  const moves = [...of('position.changed'), ...of('hedge.updated'), ...of('venue.transfer').filter(({ payload }) => payload.status === 'DELIVERED')];
  const best = of('score').map(({ payload }) => payload.options.find(({ chosen }) => chosen)).filter(Boolean)[0];
  const describe = ({ type, payload }) => type === 'hedge.updated' ? `hedged the asset share from ${payload.beforePct}% to ${payload.afterPct}%`
    : type === 'venue.transfer' ? `moved ${payload.amount} mUSD ${payload.venue}` : payload.change === 'reduce' ? `withdrew ${payload.removed} of the liquidity from every venue to the vault`
      : payload.change === 'redeploy' ? 'redeployed idle funds into new ranges' : `${payload.change === 'resize' ? 'resized' : 'recentred'} the ${payload.venue} range to ${payload.range[0].toFixed(2)} – ${payload.range[1].toFixed(2)}`;
  const waiting = of('approval.requested').length > of('approval.owner').length;
  // Several withdrawals in a row read as one: how much came out in total, and in how many steps.
  const deployed = (desk) => desk.venues.reduce((sum, venue) => sum + positionValue(venue.position, desk.price), 0);
  const withdrawals = moves.filter(({ payload }) => payload.change === 'reduce');
  const pulled = deployed(story.before) > 0 ? 1 - deployed(story.after) / deployed(story.before) : 0;
  const steps = [
    ...(withdrawals.length > 1 ? [`pulled ${Math.round(pulled * 100)}% of the liquidity back to the vault in ${withdrawals.length} steps of ${withdrawals[0].payload.removed} each`] : withdrawals.map(describe)),
    ...moves.filter(({ payload }) => payload.change !== 'reduce').map(describe),
  ];
  return {
    forecast: story.forecast, breakEven: story.breakEven, before: story.before, after: story.after, waiting, onchain: grouped(story.onchain ?? []),
    lines: [
      paid && ['Analyst', `bought the forecast from the quant model agent for ${paid.payload.amount} ℏ over x402.`],
      best && ['Quant', `scored the options. Best: ${best.label.toLowerCase()}, ${best.score >= 0 ? '+' : ''}${best.score.toFixed(2)} an hour against keeping.`],
      vetoes.length ? ['Risk Officer', `vetoed "${vetoes[0].payload.action}". ${vetoes[0].payload.reason}`] : null,
      of('risk.verdict').some(({ payload }) => payload.status === 'APPROVE') && moves.length ? ['Risk Officer', 'approved the action that fits your rules.'] : null,
      waiting ? ['You', 'are asked to approve before anything moves.'] : moves.length ? ['Executor', `${steps.join(', then ')}.`] : ['Executor', 'did nothing. Keeping the positions was the best option.'],
    ].filter(Boolean),
  };
}

// Live desk and the two recorded events, as one switch at the top of the desk.
export const MODES = { live: 'Live', depeg: 'USDC depeg', hims: 'HIMS squeeze' };
export function Modes({ mode }) {
  return <nav className="modes" aria-label="Mode">{Object.entries(MODES).map(([id, label]) => <a key={id} href={id === 'live' ? '/desk/live' : `/desk/live?mode=${id}`} className={mode === id ? 'on' : ''} aria-current={mode === id ? 'page' : undefined}>
    {id === 'live' && <i className="livedot" aria-hidden="true" />}{label}</a>)}</nav>;
}

export function Chat({ messages, chips, onSend, placeholder }) {
  const [text, setText] = useState('');
  const box = useRef(null);
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [messages.length]);
  const submit = (event) => { event.preventDefault(); if (text.trim()) { onSend(text.trim()); setText(''); } };
  return <aside className="talk">
    <header><b>Your agents</b><Info side="left">Every message the agents send each other appears here. You can also type a rule, for example "max 30% per action" or "ask me before hedges".</Info></header>
    <ol ref={box}>{messages.map((message) => <li key={message.id} className={(TONE[message.actor] ?? 'sys') + (message.veto ? ' veto' : '') + (message.ask ? ' ask' : '') + (message.mine ? ' mine' : '')}>
      <b>{message.actor === 'Owner' ? 'You' : message.actor}<time>{message.time}</time>{message.onchain && <em>ON-CHAIN</em>}</b><p>{message.text}</p>
      {message.links?.length > 0 && <small className="message-ref">{message.links.map((link) => <a key={link.href} href={link.href} target="_blank" rel="noreferrer">{link.label} ↗</a>)}</small>}</li>)}</ol>
    <div className="chips">{chips.map((chip) => <button type="button" key={chip.label} className={chip.tone ?? ''} onClick={() => onSend(chip.send ?? chip.label)}>{chip.label}</button>)}</div>
    <form onSubmit={submit}>
      <input value={text} onChange={(event) => setText(event.target.value)} placeholder={placeholder} aria-label="Message the desk" />
      <button type="submit" aria-label="Send">↑</button>
    </form>
  </aside>;
}

function useLive(assetId, readOnly) {
  const asset = assetOf(assetId);
  const [market, setMarket] = useState(null);
  const [desk, setDesk] = useState(null);
  const [shown, setShown] = useState(null);
  const [guardrail, setGuardrail] = useState({ ...GUARDRAILS.balanced });
  const [approval, setApproval] = useState({ mode: 'auto', ask: [] });
  const [running, setRunning] = useState(true);
  const [dial, setDial] = useState(null);
  const [messages, setMessages] = useState([]);
  const [active, setActive] = useState(null);
  const [latest, setLatest] = useState({});
  const [flow, setFlow] = useState(null);
  const [capital, setCapital] = useState(null);
  const [ticks, setTicks] = useState([]);
  const [markers, setMarkers] = useState([]);
  const [clockNow, setClockNow] = useState(Date.now());
  const [idle, setIdle] = useState(true);
  const [report, setReport] = useState(null);
  const [setup, setSetup] = useState(null);
  const queue = useRef([]);
  const state = useRef({});
  const story = useRef(null);
  const signer = useRef(null);
  const jobs = useRef({ saucerswap: Promise.resolve(), uniswap: Promise.resolve() });   // one queue per chain, so the two run side by side
  const working = useRef(0);
  const [armed, setArmed] = useState(false);
  const [shock, setShock] = useState(0);
  const [onchainBusy, setOnchainBusy] = useState(false);
  const flowShares = useRef(VENUES.map(({ flowShare }) => flowShare));
  state.current = { desk, market, guardrail, approval, dial, setup, armed, shock };
  const withdrawn = useRef({});   // what each real position has handed back to the wallet, so it can be put back later

  useEffect(() => {
    let stop = false;
    const load = async () => { try { const body = await (await fetch(`/api/desk/market?asset=${asset.id}`, { cache: 'no-store' })).json();
      if (!stop && body.price) { setMarket({ ...body, readAt: Date.now() }); setTicks((current) => [...current, [Date.now(), body.price * (1 + state.current.shock)]].slice(-400)); } } catch { /* keep the last reading */ } };
    load();
    const timer = setInterval(load, 15_000), tick = setInterval(() => setClockNow(Date.now()), 1000);
    return () => { stop = true; clearInterval(timer); clearInterval(tick); };
  }, [asset.id]);
  useEffect(() => { if (readOnly) return; const saved = loadSetup(); if (!saved) return; setSetup(saved);
    if (saved.guardrail) setGuardrail(saved.guardrail); if (saved.approval) setApproval(saved.approval);
    if (saved.shares) flowShares.current = VENUES.map(({ id }) => saved.shares[id] ?? 0); }, []);
  // The wallet that owns the real positions, if this tab still has it from onboarding.
  useEffect(() => { if (readOnly) return; (async () => { try { const key = window.sessionStorage.getItem('makermind.session.key'); if (!key) return;
    const { Wallet } = await import('ethers'); signer.current = new Wallet(key); setArmed(true); } catch { /* ask for the password instead */ } })(); }, []);
  const unlock = async (password) => {
    if (readOnly) return;
    const { savedWalletId, unlockAccount } = await import('../../../lib/judge-wallet');
    signer.current = await unlockAccount(savedWalletId(), password);
    try { window.sessionStorage.setItem('makermind.session.key', signer.current.privateKey); } catch { /* this tab only */ }
    setArmed(true);
  };
  useEffect(() => { if (market && !desk) { const saved = readOnly ? null : loadSetup(); const fresh = createDesk({ price: market.price, capital: saved?.capital ?? 10_000, shares: saved?.shares ?? null }); setDesk(fresh); setShown(fresh); } }, [market, desk]);

  const say = useCallback((actor, text, extra = {}) => setMessages((current) => [...current, { id: `${Date.now()}-${current.length}`, actor, time: clock(Date.now()), text, ...extra }].slice(-120)), []);
  // Real transactions run one after another, in the order the desk decided them.
  const real = () => { const wallet = state.current.setup?.wallet; return state.current.armed && signer.current ? { saucerswap: wallet?.position?.serial ?? null, uniswap: wallet?.uniswap?.id ?? null } : {}; };
  const onchain = (work, lanes = ['saucerswap', 'uniswap']) => {
    working.current += 1; setOnchainBusy(true);
    const run = Promise.all(lanes.map((lane) => jobs.current[lane])).then(work).catch((error) => say('Executor', `On-chain step failed: ${error.shortMessage || error.message}`, { veto: true }))
      .finally(() => { working.current -= 1; if (!working.current) setOnchainBusy(false); });
    for (const lane of lanes) jobs.current[lane] = run;
  };
  const note = (text, links, tale, meta = {}) => { say('Executor', text, { onchain: true, links }); (tale ?? story.current)?.onchain?.push({ text, links, ...meta }); };
  // Mirrors a withdrawal or a redeployment the desk decided onto the real positions.
  const mirror = (events) => {
    const ids = real(); const tale = story.current;
    for (const { type, payload } of events) {
      if (type !== 'position.changed') continue;
      if (payload.change === 'reduce') { const share = parseFloat(payload.removed) / 100;
        for (const venue of ['saucerswap', 'uniswap']) if (ids[venue] != null) onchain(async () => { const A = await chain();
          const out = await A.withdraw(signer.current, venue, ids[venue], share);
          const kept = withdrawn.current[venue] ?? { usd: 0n, asset: 0n }; withdrawn.current[venue] = { usd: kept.usd + out.usd, asset: kept.asset + out.asset };
          note(`Withdrew ${payload.removed} of your ${A.REAL[venue].name} position to your wallet: ${money(A.whole(out.usd))} mUSD and ${A.whole(out.asset).toFixed(2)} mNVDA.`, [{ href: out.link, label: `${A.REAL[venue].chain} transaction` }], tale, { withdrew: venue, name: A.REAL[venue].name, usd: A.whole(out.usd), asset: A.whole(out.asset) }); }, [venue]); }
      if (payload.change === 'redeploy') for (const venue of ['saucerswap', 'uniswap']) if (ids[venue] != null) onchain(async () => { const A = await chain();
        const back = withdrawn.current[venue]; if (!back || (back.usd <= 0n && back.asset <= 0n)) return;
        withdrawn.current[venue] = { usd: 0n, asset: 0n };
        const put = await A.deposit(signer.current, venue, ids[venue], back);
        note(`Put ${money(A.whole(back.usd))} mUSD and ${A.whole(back.asset).toFixed(2)} mNVDA back into your ${A.REAL[venue].name} position.`, [{ href: put.link, label: `${A.REAL[venue].chain} transaction` }], tale); }, [venue]);
    }
  };
  const push = useCallback((events, after) => { setIdle(false); queue.current.push(...events.map((event) => ({ event })), ...(after ? [{ after }] : [])); }, []);

  useEffect(() => {
    let timer = 0;
    // Reveal one queued event at a time, so each message can be read.
    const reveal = () => {
      const item = queue.current.shift();
      if (!item) {
        setActive(null); setFlow(null); setCapital(null); setIdle(true);
        if (story.current?.done && !working.current) { setReport(story.current.custom ?? summarise(story.current)); story.current = null; }
        return 500;
      }
      if (item.after) { setShown(item.after); return 60; }
      const { event } = item;
      const line = read(event);
      setActive(event.type === 'agent.completed' ? null : event.actor);
      if (!line) return 250;
      setLatest((current) => ({ ...current, [event.actor]: line.text }));
      setFlow(line.flow); setCapital(line.capital ?? null);
      say(event.actor, line.text, { veto: line.veto, ask: line.ask });
      if (line.capital && event.type !== 'venue.transfer') setMarkers((current) => [...current, { x: Date.now(), label: event.payload.change ?? 'hedge', color: '#4ade80' }].slice(-8));
      return line.hold ?? (line.capital ? STEP_MS + 1400 : STEP_MS);
    };
    const step = () => { timer = setTimeout(step, reveal()); };
    timer = setTimeout(step, 400);
    return () => clearTimeout(timer);
  }, [say]);

  useEffect(() => {
    if (!running) return undefined;
    const pass = () => {
      const now = state.current;
      if (!now.desk || !now.market || now.desk.pending || queue.current.length) return;
      const drift = flowShares.current.map((share) => share <= 0 ? 0 : Math.max(0.08, share + (Math.random() - 0.5) * 0.06));
      const sum = drift.reduce((total, share) => total + share, 0);
      flowShares.current = drift.map((share) => share / sum);
      const result = runPass(now.desk, { price: now.market.price * (1 + now.shock), scenarioPrice: now.shock !== 0, liveVol: now.market.hourlyVol, dialVol: now.dial, dialSource: 'forecast', guardrail: now.guardrail, approval: now.approval,
        flowShares: flowShares.current, elapsedHours: PASS_MS / 3_600_000, at: Date.now() });
      if (story.current && !story.current.done) {
        const tale = story.current;
        tale.events.push(...result.events); tale.passes += 1; tale.after = result.desk;
        const moved = result.events.some(({ type }) => ['position.changed', 'hedge.updated', 'venue.transfer'].includes(type));
        // The story ends once the desk settles, asks the owner, or has acted three times.
        if (!moved || result.desk.pending || tale.passes >= 3) tale.done = true;
      }
      setDesk(result.desk); push(result.events, result.desk); mirror(result.events);
    };
    pass();
    const timer = setInterval(pass, PASS_MS);
    return () => clearInterval(timer);
  }, [running, push]);

  const decide = (approved) => {
    const pending = desk?.pending; if (!pending) return;
    const events = [{ id: `${pending.id}:owner`, decisionId: pending.id, at: Date.now(), actor: 'Owner', type: 'approval.owner', payload: { approved, action: pending.label } }];
    const next = approved ? execute(desk, pending, { id: pending.id, at: Date.now(), events, injected: pending.injected }) : { ...desk, pending: null };
    setDesk(next); push(events, next); mirror(events);
  };
  const inject = () => {
    if (!desk || !market) return;
    story.current = { forecast: FORECAST, breakEven: economics(desk, FORECAST).breakEven, before: desk, after: desk, events: [], onchain: [], passes: 0, done: false };
    setReport(null); setDial(FORECAST); setRunning(true);
    say('Quant model agent', `New forecast available: hourly volatility ${pct(FORECAST, 2)}. Price 0.005 ℏ over x402.`);
  };
  // The big-trade scenario: a large sell moves the pool price, the positions take on more of the asset, and the desk hedges.
  // The trade and the hedge are simulated; no hedge venue is connected on testnet.
  const bigTrade = () => {
    if (!desk || !market || shock) return;
    const price = market.price * (1 + BIG_TRADE);
    const moved = { ...structuredClone(desk), price };
    const before = summary(moved);
    const [low, high] = guardrail.baseBand;
    const target = (low + high) / 2;
    const size = Math.max(0, (before.baseShare - target) * before.value);
    const id = `trade-${Date.now()}`; const at = Date.now();
    const emit = (actor, type, payload) => events.push({ id: `${id}:${events.length}`, decisionId: id, at, actor, type, payload });
    const events = [];
    const vol = Math.max(dial ?? market.hourlyVol, Math.abs(BIG_TRADE));
    const action = { type: 'hedge', sell: true, size, targetShare: target, urgent: true, route: routeCosts(size, vol, { urgent: true }),
      label: `Sell ${money(size)} mUSD of NVDA as a hedge, to hold ${Math.round(target * 100)}%` };
    setShock(BIG_TRADE); setReport(null);
    setTicks((current) => [...current, [Date.now(), price]].slice(-400));
    setMarkers((current) => [...current, { x: Date.now(), label: 'big sell', color: '#f26d85' }].slice(-8));
    emit('Analyst', 'market', { label: `PRICE ${(BIG_TRADE * 100).toFixed(1)}%`, text: `A large sell just hit the pools. Price ${(BIG_TRADE * 100).toFixed(1)}% to ${price.toFixed(2)}. The pools handed you NVDA on the way down: ${Math.round(before.baseShare * 100)}% of your capital is now in NVDA. Your band is ${Math.round(low * 100)}–${Math.round(high * 100)}%.` });
    emit('Analyst', 'proposal', { action: 'hedge', task: action.label });
    emit('Quant', 'score', { unit: 'per hour against keeping', options: [{ type: 'hedge', label: action.label, score: size * vol - action.route.routes.find(({ id: r }) => r === action.route.chosen).cost, chosen: true },
      { type: 'keep', label: 'Keep everything as it is', score: 0 }] });
    emit('Quant', 'route', { ...action.route, size });
    emit('Risk Officer', 'risk.verdict', { status: 'APPROVE', action: action.label, reason: 'The hedge brings the asset share back inside your band.' });
    if (needsOwner(action, approval)) {
      moved.pending = { ...action, id, hourlyVol: vol, injected: true };
      emit('Owner', 'approval.requested', { action: action.label });
      setDesk(moved); return push(events, moved);
    }
    emit('Owner', 'approval.auto', { action: action.label });
    const next = execute(moved, action, { id, at, events, injected: true });
    const after = summary(next);
    story.current = { done: true, onchain: [], events, custom: {
      title: ['A ', ['large sell'], ' moved the pool ', [`${Math.abs(BIG_TRADE * 100).toFixed(1)}%`], '. Your desk hedged.'],
      lines: [['Analyst', `saw your positions absorb the sell: ${Math.round(before.baseShare * 100)}% of your capital in NVDA, above your ${Math.round(high * 100)}% limit.`],
        ['Quant', `priced the hedge and chose the route: ${action.route.routes.find(({ id: r }) => r === action.route.chosen).label.toLowerCase()}.`],
        ['Risk Officer', 'approved it. The hedge brings the asset share back inside your band.'],
        ['Executor', `sold ${(size / price).toFixed(2)} NVDA against the position at ${price.toFixed(2)}. Your liquidity stays in the pools and keeps earning fees.`]],
      facts: [['Share of capital in NVDA', <>{Math.round(before.baseShare * 100)}% → <b>{Math.round(after.baseShare * 100)}%</b></>], ['Hedge', <><b>short {(size / price).toFixed(2)} NVDA</b> · simulated</>]] } };
    setDesk(next); push(events, next);
  };
  const calm = () => { setDial(null); story.current = null; say('Desk', 'Back on the live volatility reading.'); };

  // "Move 5% from Uniswap to SaucerSwap": the owner's instruction goes through the same review, then moves real liquidity across chains.
  const move = (percent, fromId, toId) => {
    const from = desk.venues.find(({ id }) => id === fromId), to = desk.venues.find(({ id }) => id === toId);
    const share = percent / 100;
    const action = { type: 'shift', from: fromId, to: toId, share, label: `Move ${percent}% of liquidity from ${from.name} to ${to.name}` };
    const id = `owner-${Date.now()}`; const at = Date.now();
    const events = [{ id: `${id}:0`, decisionId: id, at, actor: 'Analyst', type: 'proposal', payload: { action: 'shift', task: `${action.label}, as you asked` } }];
    const total = desk.venues.reduce((sum, venue) => sum + positionValue(venue.position, desk.price), 0);
    const fromValue = positionValue(from.position, desk.price);
    const verdict = fromValue < total * share - 1e-6 ? { status: 'VETO', reason: `${from.name} holds only ${Math.round(fromValue / total * 100)}% of your liquidity.` } : review(action, desk, guardrail);
    events.push({ id: `${id}:1`, decisionId: id, at, actor: 'Risk Officer', type: 'risk.verdict', payload: { status: verdict.status, action: action.label, reason: verdict.reason } });
    if (verdict.status === 'VETO') return push(events, desk);
    const ids = real(); const live = ids[fromId] != null && ids[toId] != null;
    const next = execute(desk, action, { id, at, events });
    for (const event of events) if (event.type === 'venue.transfer') event.payload.via = live ? 'the MakerMind relayer' : null;
    setDesk(next); push(events, next);
    if (!live) return say('Desk', !setup?.wallet ? 'This desk has no real positions, so this move is simulated.' : armed ? 'One of those venues has no real position on this desk, so this move is simulated.' : 'Unlock your wallet to move the real positions. This move is simulated.');
    const tale = { custom: null, onchain: [], done: false, events: [], before: desk, after: next };
    story.current = tale; setReport(null);
    onchain(async () => { const A = await chain();
      const out = await A.withdraw(signer.current, fromId, ids[fromId], Math.min(1, total * share / fromValue));
      note(`Took ${money(A.whole(out.usd))} mUSD and ${A.whole(out.asset).toFixed(2)} mNVDA out of your ${from.name} position.`, [{ href: out.link, label: `${A.REAL[fromId].chain} transaction` }], tale);
      const carried = await A.bridge(signer.current, fromId, { usd: out.usd, asset: out.asset });
      note(`Carried them from ${A.REAL[fromId].chain} to ${A.REAL[toId].chain} through the MakerMind relayer.`, [...carried.sent.map((href, index) => ({ href, label: `Sent ${index + 1}` })), { href: carried.delivered, label: 'Delivered' }], tale);
      const put = await A.deposit(signer.current, toId, ids[toId], { usd: carried.usd, asset: carried.asset });
      note(`Added them to your ${to.name} position.`, [{ href: put.link, label: `${A.REAL[toId].chain} transaction` }], tale);
      tale.custom = { title: [`Moved `, [`${percent}%`], ` of your liquidity from ${from.name} to ${to.name}.`], onchain: tale.onchain,
        lines: [['Analyst', `proposed the move you asked for.`], ['Risk Officer', `approved it. ${verdict.reason}`], ['Executor', `took the liquidity out on ${A.REAL[fromId].chain}, carried it across, and added it on ${A.REAL[toId].chain}.`]],
        facts: [[`Left ${from.name}`, `${money(A.whole(out.usd))} mUSD + ${A.whole(out.asset).toFixed(2)} mNVDA`], [`Arrived on ${to.name}`, `${money(A.whole(carried.usd))} mUSD + ${A.whole(carried.asset).toFixed(2)} mNVDA`]] };
      tale.done = true;
    });
  };

  const send = (raw) => {
    const text = raw.toLowerCase();
    if (desk?.pending && /^(approve|yes|ok|go)/.test(text)) return decide(true);
    if (desk?.pending && /^(reject|no|deny)/.test(text)) return decide(false);
    say('Owner', raw, { mine: true });
    if (/^(start|resume|run)\b/.test(text)) { setRunning(true); return say('Desk', 'Desk running.'); }
    if (/^(pause|stop)\b/.test(text)) { setRunning(false); return say('Desk', 'Desk paused. Nothing moves until you resume.'); }
    // "move 5 percent of my tokens to saucerswap from uniswap", "shift five % from SaucerSwap into Uniswap", "rebalance 5% to uniswap"
    const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, fifteen: 15, twenty: 20, 'twenty five': 25, thirty: 30, fifty: 50, half: 50 };
    const digits = text.match(/(\d+(?:\.\d+)?)\s*(?:%|percent|per cent)/);
    const worded = Object.keys(WORDS).sort((a, b) => b.length - a.length).find((word) => new RegExp(`\\b${word}\\b\\s*(?:%|percent|per cent)?`).test(text) && (word === 'half' || /%|percent|per cent/.test(text)));
    const percent = digits ? Number(digits[1]) : worded ? WORDS[worded] : null;
    const venueOf = (word) => (word.startsWith('saucer') ? 'saucerswap' : word.startsWith('uni') ? 'uniswap' : 'robinhood');
    const named = (words) => { const match = text.match(new RegExp(`(?:${words})\\s+(?:the\\s+|my\\s+)?(saucerswap|saucer swap|saucer|uniswap|uni|robinhood)`)); return match ? venueOf(match[1]) : null; };
    if (percent && /move|shift|transfer|rebalanc|send|put|bring/.test(text) && desk) {
      let source = named('from|out of|off'), target = named('to|into|onto|in|on');
      const largest = (skip) => [...desk.venues].filter(({ id }) => id !== skip && id !== 'robinhood').sort((a, b) => b.share - a.share)[0]?.id;
      if (target && !source) source = largest(target);
      if (source && !target) target = largest(source);
      if (source && target && source !== target && percent > 0 && percent <= 100) return move(percent, source, target);
      if (source || target) return say('Desk', 'Tell me both venues, for example "move 5% from Uniswap to SaucerSwap".');
    }
    if (/inject|forecast|spike/.test(text)) return inject();
    if (/live volatility|calm|reset/.test(text)) return calm();
    const rule = applyRule(raw, guardrail, approval);
    if (rule) { setGuardrail(rule.guardrail); setApproval(rule.approval); return say('Desk', rule.reply); }
    return say('Desk', 'I did not catch that. Try "max 30% per action", "ask me before hedges", "conservative" or "pause".');
  };

  if (!market || !desk || !shown) return { ready: false, send, messages, setup, unlock, armed };
  const hourlyVol = dial ?? market.hourlyVol;
  const totals = summary(shown);
  const econ = economics(shown, hourlyVol);
  const now = Date.now();
  const from = now - 140 * 60_000;
  const price = [...market.closes.filter(([time]) => time >= from && time < (ticks[0]?.[0] ?? now)), ...ticks];
  const pending = desk.pending && idle ? desk.pending : null;
  const deployed = shown.venues.filter((venue) => positionValue(venue.position, shown.price) > 1);
  return {
    ready: true, send, messages, active, latest, flow, capital, pending, running, dial, hourlyVol, econ, market, shown, setup, report, setReport, inject, calm, decide, unlock, armed, onchainBusy, bigTrade, shock,
    livePrice: market.price * (1 + shock), hedge: shown.idle.base < -1e-6 ? { units: -shown.idle.base } : null,
    canAct: !!(setup?.wallet?.position?.serial != null || setup?.wallet?.uniswap?.id), busy: !!story.current, spent: desk.spent, budget: guardrail.dataBudget, readAgo: Math.max(0, Math.round((clockNow - market.readAt) / 1000)),
    chart: { height: 250, title: `${asset.symbol ?? asset.pair} price · live`, points: price, bucketMs: 3 * 60_000,
      domain: [Math.floor(now / 180_000) * 180_000 - 42 * 180_000, Math.floor(now / 180_000) * 180_000 + 2 * 180_000], last: market.price * (1 + shock), digits: 2,
      subtitle: 'Each candle is three minutes. The coloured bands are the concentrated-liquidity ranges, one per venue. Fees are earned only while the price is inside a band.',
      ranges: shown.venues.map((venue) => { const value = positionValue(venue.position, shown.price); return { id: venue.id, name: venue.name, logo: venue.logo, short: venue.name.slice(0, 3).toUpperCase(), color: VENUE_COLOR[venue.id],
        lower: venue.position.lower, upper: venue.position.upper, active: false, weight: 1, note: `±${pct(halfWidthOf(venue.position), 2)}` }; }),
      markers: markers.filter(({ x }) => x >= from), timeLabel: (time) => new Date(time).toISOString().slice(11, 16) + ' UTC' },
    payoff: { height: 250, curve: payoffCurve(shown), price: shown.price, lower: deployed.length ? Math.min(...deployed.map(({ position }) => position.lower)) : 0,
      upper: deployed.length ? Math.max(...deployed.map(({ position }) => position.upper)) : 0, breakEven: econ.breakEven, hourlyVol, fees: econ.fees, loss: econ.lvr },
    venues: shown.venues.map((venue) => { const value = positionValue(venue.position, shown.price);
      return { ...venue, value, range: `range ${venue.position.lower.toFixed(2)} – ${venue.position.upper.toFixed(2)} (±${pct(halfWidthOf(venue.position), 1)})` }; }),
    vault: totals.idle, total: totals.value, baseShare: totals.baseShare, band: guardrail.baseBand,
    note: `${guardrail.label} rules · ${approval.mode === 'auto' ? 'automatic inside your rules' : approval.mode === 'manual' ? 'asks every time' : `asks before ${approval.ask.map((id) => ACTION_LABELS[id].toLowerCase()).join(', ')}`} · data ${desk.spent.toFixed(3)} of ${guardrail.dataBudget} ℏ · ${totals.value - totals.hold >= 0 ? '+' : ''}${money(totals.value - totals.hold, 2)} against holding`,
    chips: pending ? [{ label: 'Approve', tone: 'go' }, { label: 'Reject', tone: 'stop' }]
      : [{ label: running ? 'Pause' : 'Resume', tone: running ? '' : 'go' }, { label: approval.mode === 'auto' ? 'Ask me before hedges' : 'Auto-approve' }],
  };
}

export function Report({ report, onClose }) {
  const deployed = (desk) => desk.venues.reduce((sum, venue) => sum + positionValue(venue.position, desk.price), 0);
  const loss = (desk) => economics(desk, report.forecast).lvr;
  const facts = report.facts ?? [['Liquidity in the pools', <>{money(deployed(report.before))} → <b>{money(deployed(report.after))}</b></>],
    ['Expected loss at this volatility', <>{money(loss(report.before), 1)} → <b>{money(loss(report.after), 1)}</b> an hour</>]];
  return <div className="desk-report" role="dialog" aria-modal="true" aria-labelledby="desk-report-title">
    <div>
      <small>{report.kicker ?? 'What your desk just did'}</small>
      <h2 id="desk-report-title">{report.title ? report.title.map((part, index) => Array.isArray(part) ? <b key={index}>{part[0]}</b> : part)
        : <>Volatility forecast <b>{pct(report.forecast, 1)}</b> an hour. Your break-even is <b>{pct(report.breakEven, 2)}</b>.</>}</h2>
      <ol>{report.lines.map(([who, what]) => <li key={who + what} className={TONE[who === 'You' ? 'Owner' : who] ?? ''}><b>{who}</b> {what}</li>)}</ol>
      {report.onchain?.length > 0 && <ul className="onchain"><li><b>On-chain</b></li>{report.onchain.map(({ text, links }) => <li key={text}>{text} {links?.map((link) => <a key={link.href} href={link.href} target="_blank" rel="noreferrer">{link.label} ↗</a>)}</li>)}</ul>}
      <dl>{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <button type="button" onClick={onClose} autoFocus>Back to the desk</button>
    </div>
  </div>;
}

function Unlock({ onUnlock }) {
  const [password, setPassword] = useState('');
  const [state, setState] = useState('');
  return <form className="unlock" onSubmit={async (event) => { event.preventDefault(); setState('busy'); try { await onUnlock(password); } catch { setState('wrong'); } }}>
    <input type="password" value={password} onChange={(event) => { setPassword(event.target.value); setState(''); }} placeholder={state === 'wrong' ? 'Wrong password, try again' : 'Wallet password'} aria-label="Wallet password" />
    <button type="submit" disabled={state === 'busy' || password.length < 10}>{state === 'busy' ? 'Unlocking…' : 'Unlock to act on-chain'}</button>
  </form>;
}

export default function LiveDesk({ initialAsset, readOnly, team, registryUnavailable }) {
  const [assetId, setAssetId] = useState(ASSETS[initialAsset] ? initialAsset : 'nvda');
  useEffect(() => { const wanted = initialAsset ?? (readOnly ? null : loadSetup()?.asset); if (ASSETS[wanted]) setAssetId(wanted); }, [initialAsset]);
  const view = useLive(assetId, readOnly);
  const [tab, setTab] = useState('price');
  // A hedge changes the payoff, so the chart turns to it when one opens.
  const hedged = !!view.hedge;
  useEffect(() => { if (hedged) setTab('payoff'); }, [hedged]);
  const paying = view.flow?.kind === 'pay' || view.flow?.kind === 'data';
  const wallet = view.setup?.wallet;

  return <main className={`desk3 mine ${fonts}`}>
    <section className="world">
      {view.ready ? <Scene view={view}>
        {AGENTS.map((agent) => { const speaking = view.active === agent.id || (view.pending && agent.id === 'Owner'); const to = view.flow?.from === agent.id ? view.flow.to : null;
          return <div key={agent.id} data-anchor={`agent:${agent.id}`} className={`tag3 agent ${agent.tone}${speaking ? ' on' : ''}`}>
            <b>{agent.label}</b><small>{agent.role}</small>
            {speaking && view.latest[agent.id] && <p>{to && <i>to {to === 'all' ? 'everyone' : to === 'Owner' ? 'you' : to === 'Data' ? 'the quant model agent' : to}</i>}{view.latest[agent.id]}</p>}</div>; })}
        <div data-anchor="agent:Hub" className="tag3 agent hub"><b><img src="/logos/hedera.svg" alt="" />Hedera HCS</b><small>decision record</small></div>
        <div data-anchor="agent:Data" className={'tag3 agent data' + (paying ? ' on' : '')}><b>Quant model agent</b>
          <small>{paying ? (view.flow.kind === 'pay' ? `x402 · paying ${view.flow.amount} ℏ` : 'x402 · paid, forecast delivered') : `x402 · ${view.spent.toFixed(3)} of ${view.budget} ℏ spent`}</small></div>
        {view.venues.map((venue) => <div key={venue.id} data-anchor={`venue:${venue.id}`} data-align="above" className={`tag3 venue${venue.value < 1 ? ' empty' : ''}${view.capital?.venues?.includes(venue.id) ? ' on' : ''}`} style={{ '--venue': VENUE_COLOR[venue.id] }}>
          <span><img src={venue.logo} alt="" /><b>{venue.name}</b></span><strong>{money(venue.value)}</strong><small>{venue.value < 1 ? 'nothing deployed' : venue.range}</small></div>)}
        <div data-anchor="venue:vault" data-align="above" className={'tag3 venue vault' + (view.capital && (view.capital.venues.includes('vault') || ['toVault', 'fromVault'].includes(view.capital.direction)) ? ' on' : '')}>
          <span><b>{view.hedge ? 'Vault · hedged' : 'Vault'}</b></span><strong>{money(view.vault)}</strong><small>{view.hedge ? `hedge · short ${view.hedge.units.toFixed(2)} NVDA` : `idle · total ${money(view.total)}`}</small></div>
      </Scene> : <p className="wait">Reading the live price…</p>}

      <header className="hud top">
        <Logo size={24} />
        {!readOnly && <Modes mode="live" />}
        <div className="event"><span className="flag live">LIVE</span>{view.canAct && <span className={'flag ' + (view.armed ? 'live' : 'rec')}>{view.armed ? 'ON-CHAIN' : 'LOCKED'}</span>}<b>{readOnly ? 'Read-only market preview' : view.setup?.name ?? 'Your desk'}</b><small>{assetOf(assetId).pair} · concentrated liquidity on {view.ready ? view.venues.filter(({ value }) => value > 1).length : 3} venues</small></div>
        <section className="desk-registration" aria-label="Desk agent registration">
          {team ? <details><summary>Registered agents · read-only</summary><div><small>Owner {team.owner} · Vault {team.vault}</small>
            <small>{[['Analyst', team.analyst], ['Risk Officer', team.risk], ...(team.executor ? [['Executor', team.executor]] : [])].map(([name, id]) =>
              <a key={name} href={'https://hashscan.io/testnet/account/' + id} target="_blank" rel="noreferrer">{name} {id} ↗ </a>)}
              <a href={'https://hashscan.io/testnet/topic/' + team.topic} target="_blank" rel="noreferrer">HCS topic {team.topic} ↗</a></small></div></details>
            : <small>{registryUnavailable ? 'Agent registry unavailable' : 'Agent setup pending'}</small>}
        </section>
        {view.canAct && !view.armed && <Unlock onUnlock={view.unlock} />}
        <PoweredByHedera />
      </header>
        {(wallet?.position?.serial != null || wallet?.uniswap?.id || wallet?.robinhoodPosition?.id) && <div className="positions" aria-label="Your liquidity positions">
          <span>LP positions <Info>These are the real positions your wallet opened during setup, on public testnets. When the desk withdraws, redeploys or moves liquidity between SaucerSwap and Uniswap, it signs the same change on these positions with your wallet. The Robinhood Chain position is real too; the desk does not yet act on it. Range changes and hedges are simulated.</Info></span>
          {wallet?.position?.serial != null && <a href={`https://hashscan.io/testnet/token/0.0.1310436/${wallet.position.serial}`} target="_blank" rel="noreferrer"><img src="/logos/saucerswap.png" alt="" />SaucerSwap #{wallet.position.serial} ↗</a>}
          {wallet?.uniswap?.id && <a href={`https://app.uniswap.org/positions/v3/ethereum_sepolia/${wallet.uniswap.id}`} target="_blank" rel="noreferrer"><img src="/logos/uniswap.svg" alt="" />Uniswap #{wallet.uniswap.id} ↗</a>}
          {wallet?.robinhoodPosition?.id && <a href={`https://explorer.testnet.chain.robinhood.com/token/0x58daec3116aae6d93017baaea7749052e8a04fa7/instance/${wallet.robinhoodPosition.id}`} target="_blank" rel="noreferrer"><img src="/logos/robinhood.svg" alt="" />Robinhood #{wallet.robinhoodPosition.id} ↗</a>}
        </div>}

      {view.ready && <div className="chartdock">
        <div className="modes small" role="tablist" aria-label="Chart">
          <button type="button" role="tab" aria-selected={tab === 'price'} className={tab === 'price' ? 'on' : ''} onClick={() => setTab('price')}>{assetOf(assetId).symbol ?? 'Market'} price</button>
          <button type="button" role="tab" aria-selected={tab === 'payoff'} className={tab === 'payoff' ? 'on' : ''} onClick={() => setTab('payoff')}>Payoff curve</button>
        </div>
        {tab === 'payoff' ? <PayoffChart {...view.payoff} /> : <PriceChart {...view.chart} />}
      </div>}

      {view.ready && <footer className="hud bottom">
        {view.dial == null
          ? <button type="button" className="inject" onClick={view.inject}>Inject a volatility forecast</button>
          : <button type="button" className="inject calm" onClick={view.calm} disabled={view.busy || view.onchainBusy}>{view.busy || view.onchainBusy ? 'The desk is reacting…' : 'Back to live volatility'}</button>}
        {view.shock === 0 ? <button type="button" className="inject second" onClick={view.bigTrade} disabled={view.busy}>Inject a big trade</button>
          : <button type="button" className="inject calm" onClick={() => window.location.reload()}>Reset the desk</button>}
        <span className={'stat' + (view.dial != null ? ' loss' : '')}>Volatility <b>{pct(view.hourlyVol, 2)}</b> an hour{view.dial != null ? ' · forecast' : ''} · break-even <b>{pct(view.econ.breakEven, 2)}</b></span>
        <span className="stat live"><i className="livedot" aria-hidden="true" />{assetOf(assetId).symbol ?? 'Price'} <b>{view.livePrice.toFixed(2)}</b> · {view.shock ? `after a ${Math.abs(view.shock * 100).toFixed(1)}% sell (simulated)` : `read ${view.readAgo}s ago`}</span>
        <span className="stat">In NVDA <b>{Math.round(view.baseShare * 100)}%</b>{view.hedge ? ' · hedged' : ''} · band {Math.round(view.band[0] * 100)}–{Math.round(view.band[1] * 100)}%</span>
        <span className="stat">Fees <b>{money(view.econ.fees, 1)}</b>/h · expected loss <b className="loss">{money(view.econ.lvr, 1)}</b>/h</span>
        <span className="stat">{view.payoff.upper > view.payoff.lower ? <>Concentrated liquidity · earning only between <b>{view.payoff.lower.toFixed(2)}</b> and <b>{view.payoff.upper.toFixed(2)}</b></> : <>Concentrated liquidity · <b>all withdrawn to the vault</b></>}</span>
        {view.onchainBusy && <span className="stat live"><i className="livedot" aria-hidden="true" />Signing on-chain…</span>}
        <Info side="up">{view.note}</Info>
      </footer>}
      {view.report && <Report report={view.report} onClose={() => view.setReport(null)} />}
    </section>
    <Chat messages={view.messages ?? []} chips={view.chips ?? []} onSend={view.send} placeholder={view.pending ? 'Approve or reject…' : 'Try: move 5% from Uniswap to SaucerSwap'} />
  </main>;
}
