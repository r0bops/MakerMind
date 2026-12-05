'use client';

import { useEffect, useState } from 'react';
import { GUARDRAILS, VENUES } from '../../lib/desk-engine';
import { EXAMPLE_RULES, applyRule, describeRules, saveSetup } from '../../lib/intent';
import { Info, Logo, PoweredByHedera, fonts } from '../brand';

const VENUE_COLOR = { saucerswap: '#7CFF6B', robinhood: '#CCFF00', uniswap: '#FF4FA3' };
const ASSETS = [
  { id: 'nvda', pair: 'mNVDA / mUSD', name: 'NVDA stock token', note: 'Live price from Robinhood Chain', ready: true },
  { id: 'eth', pair: 'WETH / USDC', name: 'Ether', note: 'Deep pools on all three venues', ready: true },
  { id: 'tsla', pair: 'TSLA / USDG', name: 'TSLA stock token', note: 'Coming soon' },
  { id: 'usdc', pair: 'USDC / USDT', name: 'Stablecoin pair', note: 'Coming soon' },
];
const GOALS = [
  { id: 'conservative', title: 'Protect capital first', text: 'Small steps, tight limits, less in any one place.' },
  { id: 'balanced', title: 'Steady fee income', text: 'Room to act, with limits on size and concentration.' },
  { id: 'active', title: 'Maximise fees', text: 'Widest limits. The desk can move everything at once.' },
];
// The testnet identities this demo desk runs under. They are real accounts and a real topic on Hedera testnet.
// Colours match the desk.
const AGENTS = [
  { name: 'Analyst', color: '#5aa9ff', role: 'Reads the market. Proposes actions.', id: '0.0.11720934', kind: 'account' },
  { name: 'Quant', color: '#b08cff', role: 'Prices each action against holding.', id: null,
    why: 'The Quant is fixed code, not an AI model, so it has no account and signs nothing. Its identity is the fingerprint of its code: the same code and the same inputs always give the same scores, so anyone can re-run and check them.' },
  { name: 'Risk Officer', color: '#ffb454', role: 'Enforces your rules. Can veto.', id: '0.0.11720937', kind: 'account' },
  { name: 'Executor', color: '#4ade80', role: 'Moves funds, within your limits.', id: '0.0.11719995', kind: 'account' },
  { name: 'Message record', color: '#f5f5f5', role: 'Public log of every decision.', id: '0.0.11720942', kind: 'topic' },
];
// Each limit, why it exists, and what moving it does.
const LIMITS = [
  { key: 'band', label: 'Share held in the asset', unit: '%',
    why: 'How much of your money may sit in the asset rather than in dollars. When the mix drifts outside this band the desk hedges it back. A narrower band means less exposure to its price, but more hedging trades and their cost.' },
  { key: 'maxVenueShare', label: 'Most on one venue', unit: '%', min: 20, max: 100, step: 5,
    why: 'Caps how much of your liquidity can sit on a single venue, so one venue failing or one chain stalling cannot affect everything. Lower is safer; higher lets the desk follow trading volume more freely.' },
  { key: 'maxActionShare', label: 'Most moved in one action', unit: '%', min: 10, max: 100, step: 5,
    why: 'Caps how much the desk can move in a single step, so one wrong decision cannot move the whole position. Lower is safer; higher lets the desk get out faster when it needs to.' },
  { key: 'dataBudget', label: 'Data budget', unit: 'HBAR', min: 0, max: 2, step: 0.05, raw: true,
    why: 'The most the Analyst may spend buying forecasts. A reading costs 0.005 HBAR, so 0.25 HBAR buys 50 readings. When it runs out the desk falls back to its own free estimate.' },
];
const STEPS = ['Capital', 'Asset', 'Venues', 'Goal', 'Rules', 'Agents', 'Review'];
const DEFAULT_CAPITAL = 1_000;
const DEFAULT_ASSET = 'nvda';
const DEFAULT_GOAL = 'balanced';
const DEFAULT_APPROVAL = { mode: 'auto', ask: [] };
const money = (value) => Math.round(value).toLocaleString('en-US');
const toSlider = (value) => Math.log10(value / 1000) / 3 * 100;
const fromSlider = (position) => { const raw = 1000 * 10 ** (position / 100 * 3); const unit = raw < 10_000 ? 500 : raw < 100_000 ? 5_000 : 50_000; return Math.round(raw / unit) * unit; };

// A number field that lets you type freely and applies the value, clamped, when you finish.
function Num({ value, min, max, step, label, onCommit }) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText(String(value)); }, [value]);
  const commit = () => { const number = Number(text); if (text === '' || Number.isNaN(number)) { setText(String(value)); return; }
    const next = Math.min(max, Math.max(min, number)); onCommit(next); setText(String(next)); };
  return <input type="number" inputMode="decimal" min={min} max={max} step={step} value={text} aria-label={label} onChange={(event) => setText(event.target.value)}
    onBlur={commit} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }} />;
}

const SOURCE = 'https://github.com/r0bops/MakerMind/blob/main/packages/decision/quant-scoring.mjs';

function launchSimulation(config) {
  saveSetup({ ...config, source: 'simulation' });
  window.location.href = `/desk?source=simulated&asset=${config.asset}`;
}

export default function Onboard({ quantHash = null, quantCommit = null }) {
  const [customizing, setCustomizing] = useState(false);
  const restartSimulation = () => launchSimulation({
    capital: DEFAULT_CAPITAL,
    asset: DEFAULT_ASSET,
    shares: Object.fromEntries(VENUES.map(({ id, share }) => [id, share])),
    goal: DEFAULT_GOAL,
    guardrail: GUARDRAILS[DEFAULT_GOAL],
    approval: DEFAULT_APPROVAL,
    rules: [],
  });

  return <main className={`onboard ${fonts}`}>
    <header><Logo size={22} /><PoweredByHedera /></header>
    {customizing
      ? <SimulationSetup quantHash={quantHash} quantCommit={quantCommit} onBack={() => setCustomizing(false)} />
      : <section className="desk-entry" aria-labelledby="desk-entry-title">
        <h1 id="desk-entry-title">Choose how to start</h1>
        <div className="entry-funded">
          <div>
            <h2>Funded testnet desk</h2>
            <p>Inspect the team’s SaucerSwap position on Hedera and Uniswap positions on Robinhood Chain and Ethereum Sepolia. No wallet needed.</p>
          </div>
          <div className="entry-actions">
            <a className="entry-primary" href="/demo">Open testnet demo</a>
            <a className="entry-vault" href="/desk?source=verified&view=funded">View funded positions</a>
          </div>
        </div>
        <div className="entry-simulation">
          <div>
            <h2>Simulation</h2>
            <p>Each quick start resets to {money(DEFAULT_CAPITAL)} in virtual capital with balanced guardrails.</p>
          </div>
          <div className="entry-actions">
            <button type="button" onClick={restartSimulation}>Start simulation</button>
            <button type="button" className="entry-customize" onClick={() => setCustomizing(true)}>Customize setup</button>
          </div>
        </div>
        <a className="entry-vault" href="/vault">Manage a testnet vault</a>
      </section>}
  </main>;
}

function SimulationSetup({ quantHash, quantCommit, onBack }) {
  const [step, setStep] = useState(0);
  const [capital, setCapital] = useState(DEFAULT_CAPITAL);
  const [asset, setAsset] = useState(DEFAULT_ASSET);
  const [picked, setPicked] = useState(VENUES.map(({ id }) => id));
  const [goal, setGoal] = useState(DEFAULT_GOAL);
  const [guardrail, setGuardrail] = useState(GUARDRAILS[DEFAULT_GOAL]);
  const [approval, setApproval] = useState(DEFAULT_APPROVAL);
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
  const setLimit = (key, value) => setGuardrail((current) => ({ ...current, label: 'Custom', [key]: value }));
  const toggleVenue = (id) => setPicked((current) => current.includes(id) ? (current.length > 1 ? current.filter((item) => item !== id) : current) : [...current, id]);
  const last = step === STEPS.length - 1;
  const unit = asset === 'eth' ? 'USDC' : 'mUSD';

  return <div className="frame">
      <ol className="steps">{STEPS.map((name, index) => <li key={name} className={index === step ? 'on' : index < step ? 'done' : ''}>
        <button type="button" onClick={() => setStep(index)}><i>{index + 1}</i>{name}</button></li>)}</ol>

      <section className="panel">
        {step === 0 && <>
          <h1>Simulated capital</h1>
          <p className="figure">{money(capital)} <small>{unit}</small></p>
          <input className="range" type="range" min="0" max="100" step="0.5" value={toSlider(capital)} onChange={(event) => setCapital(fromSlider(Number(event.target.value)))} aria-label="Simulated capital" />
          <div className="picks wrap">{[5_000, 10_000, 50_000, 100_000, 500_000].map((value) => <button type="button" key={value} className={capital === value ? 'on' : ''} onClick={() => setCapital(value)}>{money(value)}</button>)}</div>
        </>}
        {step === 1 && <>
          <h1>Which asset? <Info>The pair the desk provides liquidity for. One side is the asset, the other is a dollar token.</Info></h1>
          <div className="cards">{ASSETS.map((item) => <button type="button" key={item.id} disabled={!item.ready} className={asset === item.id ? 'on' : ''} onClick={() => setAsset(item.id)}>
            <b>{item.pair}</b><span>{item.name}</span><small>{item.note}</small></button>)}</div>
        </>}
        {step === 2 && <>
          <h1>Which venues? <Info>The simulation allocates your virtual capital across the selected venues. Pick at least one.</Info></h1>
          <div className="cards three">{VENUES.map((venue) => <button type="button" key={venue.id} className={picked.includes(venue.id) ? 'on' : ''} onClick={() => toggleVenue(venue.id)} style={{ '--venue': VENUE_COLOR[venue.id] }}>
            <img src={venue.logo} alt="" /><b>{venue.name}</b><span>{venue.chain}</span><small>{picked.includes(venue.id) ? `${money(capital * shares[venue.id])} ${unit} to start` : 'Not used'}</small></button>)}</div>
        </>}
        {step === 3 && <>
          <h1>What matters most? <Info>This sets your starting limits. You can change any of them in the next step.</Info></h1>
          <div className="cards three">{GOALS.map((item) => <button type="button" key={item.id} className={goal === item.id ? 'on' : ''} onClick={() => chooseGoal(item.id)}>
            <b>{item.title}</b><span>{item.text}</span></button>)}</div>
        </>}
        {step === 4 && <>
          <h1>Your rules <Info>The Risk Officer checks every action against these limits and blocks anything outside them. Set them directly, or type a rule and the desk will fill it in.</Info></h1>
          <div className="limits-edit">
            <p><span>{guardrail.label === 'Custom' ? 'Your limits' : <>Defaults for <b>{GOALS.find(({ id }) => id === goal).title.toLowerCase()}</b>. Edit any value.</>}</span>
              {guardrail.label === 'Custom' && <button type="button" onClick={() => chooseGoal(goal)}>Reset to defaults</button>}</p>
            {LIMITS.map((limit) => <div key={limit.key}>
              <label>{limit.label} <Info>{limit.why}</Info></label>
              {limit.key === 'band' ? <span className="pair">
                <Num label="Lowest share" min={0} max={Math.round(guardrail.baseBand[1] * 100) - 5} step={5} value={Math.round(guardrail.baseBand[0] * 100)} onCommit={(next) => setLimit('baseBand', [next / 100, guardrail.baseBand[1]])} />
                <i>to</i>
                <Num label="Highest share" min={Math.round(guardrail.baseBand[0] * 100) + 5} max={100} step={5} value={Math.round(guardrail.baseBand[1] * 100)} onCommit={(next) => setLimit('baseBand', [guardrail.baseBand[0], next / 100])} />
                <em>%</em></span>
                : <span className="pair"><Num label={limit.label} min={limit.min} max={limit.max} step={limit.step} value={limit.raw ? guardrail[limit.key] : Math.round(guardrail[limit.key] * 100)}
                  onCommit={(next) => setLimit(limit.key, limit.raw ? next : next / 100)} /><em>{limit.unit}</em></span>}
            </div>)}
          </div>
          <p className="or">Or say it in your own words</p>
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
          <h1>Your agents <Info>These are the roles used in the simulation. Links show the reference identities from the team’s Hedera testnet desk.</Info></h1>
          <ul className="agents">{AGENTS.map((agent) => <li key={agent.name} style={{ '--tone': agent.color }}><i />
            <div><b>{agent.name}</b><span>{agent.role}</span></div>
            {agent.id ? <a href={`https://hashscan.io/testnet/${agent.kind}/${agent.id}`} target="_blank" rel="noreferrer">{agent.id} ↗</a> : <em>{quantHash ? <a href={SOURCE} target="_blank" rel="noreferrer" title={`sha256 ${quantHash}${quantCommit ? ` · commit ${quantCommit}` : ''}`}>code {quantHash.slice(0, 10)}… ↗</a> : 'Fixed code'} <Info side="left">{agent.why}{quantCommit ? ` Recorded commit ${quantCommit}.` : ''}</Info></em>}</li>)}</ul>
        </>}
        {last && <>
          <h1>Review simulation</h1>
          <dl className="review">
            <div><dt>Virtual capital</dt><dd>{money(capital)} {unit}</dd></div>
            <div><dt>Asset</dt><dd>{ASSETS.find(({ id }) => id === asset).pair}</dd></div>
            <div><dt>Venues</dt><dd>{VENUES.filter(({ id }) => picked.includes(id)).map(({ name }) => name).join(', ')}</dd></div>
            <div><dt>Goal</dt><dd>{guardrail.label === 'Custom' ? `${GOALS.find(({ id }) => id === goal).title}, with your changes` : GOALS.find(({ id }) => id === goal).title}</dd></div>
            <div><dt>Rules</dt><dd>{describeRules(guardrail, approval).map((line) => <span key={line}>{line}</span>)}</dd></div>
          </dl>
        </>}
        <footer>
          <button type="button" className="ghost" onClick={step === 0 ? onBack : () => setStep(step - 1)}>Back</button>
          {last ? <button type="button" className="primary" onClick={() => launchSimulation({ capital, asset, shares, goal, guardrail, approval, rules })}>Start simulation</button> : <button type="button" className="primary" onClick={() => setStep(step + 1)}>Continue</button>}
        </footer>
      </section>

      <aside className="summary" aria-label="Your desk so far">
        <h2>Your simulation</h2>
        <p className="total">{money(capital)} <small>{unit} · {ASSETS.find(({ id }) => id === asset).pair}</small></p>
        <div className="split">{VENUES.map((venue) => { const share = shares[venue.id] ?? 0;
          return <div key={venue.id} className={share ? '' : 'off'} style={{ '--venue': VENUE_COLOR[venue.id] }}>
            <span><img src={venue.logo} alt="" />{venue.name}</span><div className="bar"><i style={{ width: `${share * 100}%` }} /></div><b>{share ? money(capital * share) : '—'}</b></div>; })}</div>
        <ul className="limits">{describeRules(guardrail, approval).map((line) => <li key={line}>{line}</li>)}</ul>
      </aside>
  </div>;
}
