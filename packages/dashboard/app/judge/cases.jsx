'use client';

import { useState } from 'react';
import WorkerLog from '../desk/worker-log';
import ScenarioDesk from '../desk/scenario-desk';
import { createDesk, GUARDRAILS } from '../../lib/desk-engine';
import { MARKET_CASES, advanceMarketCase, startMarketCase } from '../../lib/market-scenarios';

const workers = ['Analyst', 'Quant engine', 'Risk Officer', 'Executor'];
export default function JudgeCases({ address }) {
  const [actor, setActor] = useState(null);
  const [selected, select] = useState(null);
  const [session, setSession] = useState(null);
  const [notice, setNotice] = useState('');
  const [profile, setProfile] = useState('balanced');
  const [caseActor, setCaseActor] = useState('Analyst');
  const key = id => 'makermind.judge.case.' + address + '.' + id;
  function save(id, next) {
    setSession(next);
    try { localStorage.setItem(key(id), JSON.stringify(next)); }
    catch { setNotice('Browser storage is full. This run is available in this tab.'); }
  }
  function open(id, restart = false) {
    select(id);
    try {
      const previous = JSON.parse(localStorage.getItem(key(id)));
      if (!restart && previous?.run?.id === id) { setSession(previous); setProfile(previous.profile || 'balanced'); return; }
    } catch { /* Start an independent run if no usable checkpoint exists. */ }
    const market = { price: 1, at: Date.now() };
    const first = startMarketCase(id, createDesk({ price: 1 }), market, GUARDRAILS[profile], { mode: 'manual', ask: [] }, false);
    save(id, { profile, source: 'Simulated opening price', first, run: advanceMarketCase(first) });
  }
  return <>
    <section className="demo-live"><h2>Your cases</h2>
      <p>Run a case with virtual capital, inspect each agent’s decision, and approve or reject proposed actions. Your runs are saved in this browser.</p>
      <div className="demo-links">{Object.entries(MARKET_CASES).filter(([, spec]) => spec.moves).map(([id, spec]) =>
        <button type="button" key={id} aria-pressed={selected === id} className="demo-secondary" onClick={() => open(id)}>{spec.name}</button>)}</div>
      {session && <><label>Risk profile <select value={profile} onChange={e => setProfile(e.target.value)}>
        {Object.entries(GUARDRAILS).map(([id, limit]) => <option key={id} value={id}>{limit.label}</option>)}</select></label>{' '}
        <button className="demo-secondary" onClick={() => open(selected, true)}>Restart case with this profile</button>
        <ScenarioDesk session={session} assetSymbol="mmrUSDC / mmrUSD"
        update={change => save(selected, typeof change === 'function' ? change(session) : change)} />
        <details><summary>Agent history for this case</summary>
          <label>Agent <select value={caseActor} onChange={e => setCaseActor(e.target.value)}>
            {['Analyst', 'Quant', 'Risk Officer', 'Executor', 'Owner'].map(name => <option key={name}>{name}</option>)}</select></label>
          {session.run.events.some(event => event.actor === caseActor) ? <ol>
            {session.run.events.filter(event => event.actor === caseActor).map(event => <li key={event.id}>
              <strong>{event.type}</strong> · {event.payload.task || event.payload.reason || event.payload.action || event.payload.name || event.payload.unit || event.type}
              <pre className="demo-command">{JSON.stringify(event.payload, null, 2)}</pre></li>)}</ol> : <p>No activity from this agent in this case yet.</p>}
        </details></>}
      {notice && <p role="status">{notice}</p>}
      <h3>Recorded cases and shared testnet pool</h3>
      <div className="demo-links">{Object.entries(MARKET_CASES).filter(([, spec]) => spec.replay).map(([id, spec]) =>
        <a key={id} href={'/desk?mode=' + id}>{spec.name} replay</a>)}<a href="/desk?view=pressure">Buy pressure · separate testnet trader</a></div>
    </section>
    <section className="demo-live"><h2>Shared desk agent logs</h2><p>Inspect worker activity from the demonstration desk.</p>
      <div className="demo-links">{workers.map(name => <button key={name} className="demo-secondary" onClick={() => setActor(name)}>{name}</button>)}</div>
      {actor && <WorkerLog actor={actor} onClose={() => setActor(null)} />}
    </section>
  </>;
}
