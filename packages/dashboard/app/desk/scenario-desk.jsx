'use client';

import { createDesk, positionValue, summary } from '../../lib/desk-engine';
import { MARKET_CASES, advanceMarketCase, decideMarketCase, startMarketCase } from '../../lib/market-scenarios';

const number = value => value.toLocaleString('en-US', { maximumFractionDigits: 4 });

export function createScenarioSession(id, live) {
  const desk = createDesk({ price: live.market.price, capital: live.shown.capital, shares: live.setupShares });
  const first = startMarketCase(id, desk, live.market, live.guardrail, live.approval, false);
  return { chart: live.chart, source: live.market.source || 'Desk price feed', first, run: advanceMarketCase(first) };
}

export function scenarioView(session, live) {
  const { run, chart } = session;
  const totals = summary(run.desk);
  const venues = run.desk.venues.map(v => ({ ...v, value: positionValue(v.position, run.desk.price),
    range: number(v.position.lower) + ' – ' + number(v.position.upper) }));
  const ranges = chart.ranges.map((range, index) => {
    const venue = venues[index];
    return { ...range, lower: venue.position.lower, upper: venue.position.upper, quote: undefined,
      active: venue.value > 0, note: number(venue.flowShare * 100) + '% of flow' };
  });
  return { ...live, venues, vault: totals.idle, total: totals.value, baseShare: totals.baseShare, latest: {}, active: null,
    capital: null, flow: null, pending: null, note: MARKET_CASES[run.id].description,
    chart: { ...chart, ranges, markers: [], title: MARKET_CASES[run.id].name + ' · price and LP ranges',
      subtitle: 'Candles show observed history. The dashed path shows simulated hourly steps from the opening price.',
      scenario: { base: run.base, price: run.prices.at(-1), path: run.prices, label: 'Scenario path' } } };
}

export default function ScenarioDesk({ session, update, live }) {
  const { run, first } = session;
  const setRun = transform => update(previous => ({ ...previous, run: transform(previous.run) }));
  const spec = MARKET_CASES[run.id];
  const step = run.steps.at(-1);
  const score = run.events.findLast(e => e.type === 'score');
  const currentEvents = run.events.filter(e => e.at === step?.at);
  const risk = currentEvents.filter(e => e.type === 'risk.verdict');
  const receipt = currentEvents.find(e => e.type === 'execution.receipt');
  const totals = summary(run.desk);
  return <section className="scenario-workspace" aria-label={spec.name}>
    <header><small>Simulated desk · {live.assetSymbol}</small><h1>{spec.name}</h1><p>{spec.description}</p></header>
    {run.id === 'flow' && <label>Destination quote <select value={run.divergent ? 'divergent' : 'aligned'} onChange={event => {
      const next = { ...first, divergent: event.target.value === 'divergent' };
      update({ ...session, first: next, run: advanceMarketCase(next) });
    }}><option value="aligned">Aligned</option><option value="divergent">5% divergent</option></select></label>}
    <p><small>Opening price {number(run.base)} · {session.source} · {new Date(run.observedAt).toISOString()} · virtual starting capital {number(run.initial.capital)} ({live.hasSetupCapital ? 'desk setup' : 'demo default'})</small></p>
    <div className="scenario-step"><strong>Step {run.steps.length} of {spec.moves.length}</strong>
      {run.steps.length < spec.moves.length && <button disabled={!!run.desk.pending} onClick={() => setRun(advanceMarketCase)}>Next step</button>}
      <button onClick={() => setRun(() => first)}>Reset to opening price</button></div>
    {step && <section aria-live="polite">
      <p>Scenario price <b>{number(step.price)}</b> · modeled hourly volatility <b>{number(step.vol * 100)}%</b>
      {run.id === 'flow' && <> · Uniswap quote <b>{run.divergent ? '5% divergent' : 'aligned'}</b></>}</p>
      <h2>Agent decisions</h2>
      <p><b>Analyst</b> · {currentEvents.filter(e => e.type === 'proposal').map(e => e.payload.task).join(' → ') || 'Reviewing alternatives'}</p>
      {score && <details open><summary>Quant · projected gain over keeping the position</summary>
        <ul>{score.payload.options.map(o => <li key={o.label}>{o.label} <b>{number(o.score)}</b></li>)}</ul></details>}
      {risk.map(e => <p key={e.id}><b>Risk Officer · {e.payload.status}</b> · {e.payload.action}. {e.payload.reason}</p>)}
      {run.desk.pending ? <div className="pressure-actions"><span>Owner approval requested</span>
        <button onClick={() => setRun(r => decideMarketCase(r, true))}>Approve simulated action</button>
        <button onClick={() => setRun(r => decideMarketCase(r, false))}>Reject simulated action</button></div>
        : <p><b>Executor</b> · {receipt ? 'Simulated fill · ' + receipt.payload.action : currentEvents.some(e => e.type === 'approval.owner' && !e.payload.approved) ? 'Owner rejected the action.' : 'No action submitted.'}</p>}
      <p>LP and vault value {number(totals.value)} · holding the starting assets {number(totals.hold)}</p>
    </section>}
  </section>;
}
