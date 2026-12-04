'use client';

import { useState } from 'react';
import { GUARDRAILS, VENUES } from '../../lib/desk-engine';
import { EXAMPLE_RULES, applyRule, describeRules, saveSetup } from '../../lib/intent';
import { Info, Logo, PoweredByHedera, fonts } from '../brand';

const VENUE_COLOR = { saucerswap: '#7CFF6B', robinhood: '#CCFF00', uniswap: '#FF4FA3' };
const ASSETS = [
  { id: 'nvda', pair: 'mNVDA / mUSD', name: 'NVDA stock token', note: 'Live price from Robinhood Chain', ready: true },
  { id: 'tsla', pair: 'TSLA / USDG', name: 'TSLA stock token', note: 'Coming soon' },
  { id: 'hbar', pair: 'HBAR / USDC', name: 'HBAR', note: 'Coming soon' },
  { id: 'usdc', pair: 'USDC / USDT', name: 'Stablecoin pair', note: 'Coming soon' },
];
const GOALS = [
  { id: 'conservative', title: 'Protect capital first', text: 'Small steps, tight limits, less in any one place.' },
  { id: 'balanced', title: 'Steady fee income', text: 'Room to act, with limits on size and concentration.' },
  { id: 'active', title: 'Maximise fees', text: 'Widest limits. The desk can move everything at once.' },
];
// The testnet identities this demo desk runs under. They are real accounts and topics on Hedera testnet.
const AGENTS = [
  { name: 'Analyst', role: 'Reads the market and buys data', id: '0.0.11720934', kind: 'account' },
  { name: 'Quant', role: 'Scores every action against holding', id: 'Runs inside the desk', kind: null },
  { name: 'Risk Officer', role: 'Checks your rules and can veto', id: '0.0.11720937', kind: 'account' },
  { name: 'Executor', role: 'Moves capital, inside your limits only', id: '0.0.11719995', kind: 'account' },
  { name: 'Message record', role: 'Hedera topic the agents write to', id: '0.0.11720942', kind: 'topic' },
];
const STEPS = ['Capital', 'Asset', 'Venues', 'Goal', 'Rules', 'Agents', 'Review'];
const money = (value) => Math.round(value).toLocaleString('en-US');
const toSlider = (value) => Math.log10(value / 1000) / 3 * 100;
const fromSlider = (position) => { const raw = 1000 * 10 ** (position / 100 * 3); const unit = raw < 10_000 ? 500 : raw < 100_000 ? 5_000 : 50_000; return Math.round(raw / unit) * unit; };

export default function Onboard() {
  const [step, setStep] = useState(0);
  const [capital, setCapital] = useState(10_000);
  const [asset, setAsset] = useState('nvda');
  const [picked, setPicked] = useState(VENUES.map(({ id }) => id));
  const [goal, setGoal] = useState('balanced');
  const [guardrail, setGuardrail] = useState({ ...GUARDRAILS.balanced });
  const [approval, setApproval] = useState({ mode: 'auto', ask: [] });
  const [rules, setRules] = useState([]);
  const [draft, setDraft] = useState('');
  const [missed, setMissed] = useState(false);

  const all = picked.length === VENUES.length;
  const shares = Object.fromEntries(VENUES.filter(({ id }) => picked.includes(id)).map((venue) => [venue.id, all ? venue.share : 1 / picked.length]));
  const chooseGoal = (id) => { setGoal(id); setGuardrail({ ...GUARDRAILS[id] }); setRules([]); };
  const addRule = (text) => {
    const result = applyRule(text, guardrail, approval);
    if (!result) { setMissed(true); return; }
    setMissed(false); setGuardrail(result.guardrail); setApproval(result.approval); setRules((current) => [...current.filter((rule) => rule !== text), text]); setDraft('');
  };
  const toggleVenue = (id) => setPicked((current) => current.includes(id) ? (current.length > 1 ? current.filter((item) => item !== id) : current) : [...current, id]);
  const launch = () => { saveSetup({ capital, asset, shares, goal, guardrail, approval, rules }); window.location.href = '/desk'; };
  const last = step === STEPS.length - 1;

  return <main className={`onboard ${fonts}`}>
    <header><Logo size={22} /><PoweredByHedera /></header>
    <div className="frame">
      <ol className="steps">{STEPS.map((name, index) => <li key={name} className={index === step ? 'on' : index < step ? 'done' : ''}>
        <button type="button" onClick={() => setStep(index)}><i>{index + 1}</i>{name}</button></li>)}</ol>

      <section className="panel">
        {step === 0 && <>
          <h1>How much capital? <Info>Testnet funds only. The desk holds them in your vault and deploys them to the venues you choose. You can withdraw at any time.</Info></h1>
          <p className="figure">{money(capital)} <small>mUSD</small></p>
          <input className="range" type="range" min="0" max="100" step="0.5" value={toSlider(capital)} onChange={(event) => setCapital(fromSlider(Number(event.target.value)))} aria-label="Capital" />
          <div className="picks">{[5_000, 10_000, 50_000, 100_000, 500_000].map((value) => <button type="button" key={value} className={capital === value ? 'on' : ''} onClick={() => setCapital(value)}>{money(value)}</button>)}</div>
        </>}
        {step === 1 && <>
          <h1>Which asset? <Info>The pair the desk provides liquidity for. One side is the asset, the other is a dollar token.</Info></h1>
          <div className="cards">{ASSETS.map((item) => <button type="button" key={item.id} disabled={!item.ready} className={asset === item.id ? 'on' : ''} onClick={() => setAsset(item.id)}>
            <b>{item.pair}</b><span>{item.name}</span><small>{item.note}</small></button>)}</div>
        </>}
        {step === 2 && <>
          <h1>Which venues? <Info>The desk spreads your liquidity across these and moves it towards the one with the most trading. Pick at least one.</Info></h1>
          <div className="cards three">{VENUES.map((venue) => <button type="button" key={venue.id} className={picked.includes(venue.id) ? 'on' : ''} onClick={() => toggleVenue(venue.id)} style={{ '--venue': VENUE_COLOR[venue.id] }}>
            <img src={venue.logo} alt="" /><b>{venue.name}</b><span>{venue.chain}</span><small>{picked.includes(venue.id) ? `${money(capital * shares[venue.id])} mUSD to start` : 'Not used'}</small></button>)}</div>
        </>}
        {step === 3 && <>
          <h1>What matters most? <Info>This sets your starting limits. You can change any of them in the next step.</Info></h1>
          <div className="cards three">{GOALS.map((item) => <button type="button" key={item.id} className={goal === item.id ? 'on' : ''} onClick={() => chooseGoal(item.id)}>
            <b>{item.title}</b><span>{item.text}</span></button>)}</div>
        </>}
        {step === 4 && <>
          <h1>Your rules <Info>Type a rule in your own words or pick an example. The Risk Officer enforces these on every action. The desk understands limits on token share, action size, venue share, data budget, and when to ask you.</Info></h1>
          <form className="rule" onSubmit={(event) => { event.preventDefault(); if (draft.trim()) addRule(draft.trim()); }}>
            <input value={draft} onChange={(event) => { setDraft(event.target.value); setMissed(false); }} placeholder="For example: max 30% per action" aria-label="Type a rule" />
            <button type="submit">Add rule</button>
          </form>
          {rules.length > 0 && <ul className="added">{rules.map((rule) => <li key={rule}>{rule}</li>)}</ul>}
          {missed && <p className="missed">I did not understand that one. Try one of the examples below.</p>}
          <div className="picks wrap">{EXAMPLE_RULES.map((rule) => <button type="button" key={rule} className={rules.includes(rule) ? 'on' : ''} onClick={() => addRule(rule)}>{rule}</button>)}</div>
          <div className="approve"><span>Approvals</span>{[['auto', 'Automatic inside the rules'], ['selected', 'Ask for some actions'], ['manual', 'Ask every time']].map(([id, text]) =>
            <button type="button" key={id} className={approval.mode === id ? 'on' : ''} onClick={() => id === 'selected' ? addRule('Ask me before hedges') : addRule(id === 'auto' ? 'auto-approve' : 'ask me every time')}>{text}</button>)}</div>
        </>}
        {step === 5 && <>
          <h1>Your agents <Info>These are the Hedera testnet identities this demo desk runs under. Each agent signs its own messages, and every message is written to the topic. Your own agent accounts are created when you deploy the Scaffold HBAR template.</Info></h1>
          <ul className="agents">{AGENTS.map((agent) => <li key={agent.name}><div><b>{agent.name}</b><span>{agent.role}</span></div>
            {agent.kind ? <a href={`https://hashscan.io/testnet/${agent.kind}/${agent.id}`} target="_blank" rel="noreferrer">{agent.id} ↗</a> : <em>{agent.id}</em>}</li>)}</ul>
        </>}
        {last && <>
          <h1>Ready to launch</h1>
          <dl className="review">
            <div><dt>Capital</dt><dd>{money(capital)} mUSD</dd></div>
            <div><dt>Asset</dt><dd>{ASSETS.find(({ id }) => id === asset).pair}</dd></div>
            <div><dt>Venues</dt><dd>{VENUES.filter(({ id }) => picked.includes(id)).map(({ name }) => name).join(', ')}</dd></div>
            <div><dt>Goal</dt><dd>{guardrail.label === 'Custom' ? `${GOALS.find(({ id }) => id === goal).title}, with your changes` : GOALS.find(({ id }) => id === goal).title}</dd></div>
            <div><dt>Rules</dt><dd>{describeRules(guardrail, approval).map((line) => <span key={line}>{line}</span>)}</dd></div>
          </dl>
        </>}
        <footer>
          {step > 0 && <button type="button" className="ghost" onClick={() => setStep(step - 1)}>Back</button>}
          {last ? <button type="button" className="primary" onClick={launch}>Launch your desk</button> : <button type="button" className="primary" onClick={() => setStep(step + 1)}>Continue</button>}
        </footer>
      </section>

      <aside className="summary" aria-label="Your desk so far">
        <h2>Your desk</h2>
        <p className="total">{money(capital)} <small>mUSD · {ASSETS.find(({ id }) => id === asset).pair}</small></p>
        <div className="split">{VENUES.map((venue) => { const share = shares[venue.id] ?? 0;
          return <div key={venue.id} className={share ? '' : 'off'} style={{ '--venue': VENUE_COLOR[venue.id] }}>
            <span><img src={venue.logo} alt="" />{venue.name}</span><div className="bar"><i style={{ width: `${share * 100}%` }} /></div><b>{share ? money(capital * share) : '—'}</b></div>; })}</div>
        <ul className="limits">{describeRules(guardrail, approval).map((line) => <li key={line}>{line}</li>)}</ul>
      </aside>
    </div>
  </main>;
}
