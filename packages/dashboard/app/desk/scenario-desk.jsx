'use client';

import ScenarioReview from './scenario-review';
import { VENUE_COLOR } from './scene';
import { GUARDRAILS, createDesk, positionValue, summary } from '../../lib/desk-engine';
import { MARKET_CASES, advanceMarketCase, decideMarketCase, startMarketCase } from '../../lib/market-scenarios';

const number = value => value.toLocaleString('en-US', { maximumFractionDigits: 4 });

export function createScenarioSession(id, market, chart, setup) {
  const desk = createDesk({ price: market.price, capital: setup?.capital ?? 10_000, shares: setup?.shares });
  const first = startMarketCase(id, desk, market, setup?.guardrail ?? GUARDRAILS.balanced, setup?.approval ?? { mode: 'auto', ask: [] }, false);
  return { chart, source: chart.subtitle, hasSetupCapital: setup?.capital != null, deskName: setup?.name ?? null, position: setup?.wallet?.position ?? null, uniswap: setup?.wallet?.uniswap ?? null, first, run: advanceMarketCase(first) };
}

export function scenarioChart({ run, chart }) {
  const ranges = run.desk.venues.map(venue => ({
    id: venue.id, name: venue.name, logo: venue.logo, color: VENUE_COLOR[venue.id],
    lower: venue.position.lower, upper: venue.position.upper, active: positionValue(venue.position, run.desk.price) > 0,
    note: number(venue.flowShare * 100) + '% of flow',
  }));
  return { ...chart, ranges, title: MARKET_CASES[run.id].name + ' · simulated price and LP ranges',
    subtitle: 'Candles show observed history. The dashed line shows simulated hourly steps from the opening price.',
    scenario: { base: run.base, price: run.prices.at(-1), path: run.prices, label: 'Scenario path' } };
}

export default function ScenarioDesk({ session, update, assetSymbol }) {
  const { run, first } = session;
  const setRun = transform => update(previous => ({ ...previous, run: transform(previous.run) }));
  const spec = MARKET_CASES[run.id];
  const step = run.steps.at(-1);
  const currentEvents = run.events.filter(e => e.at === step?.at);
  const score = currentEvents.find(e => e.type === 'score');
  const risk = currentEvents.filter(e => e.type === 'risk.verdict');
  const receipt = currentEvents.find(e => e.type === 'execution.receipt');
  const totals = summary(run.desk);
  const proposal = currentEvents.find(e => e.type === 'proposal')?.payload;
  const verdict = risk.find(e => e.payload.action === proposal?.task)?.payload;
  const selectedScore = score?.payload.options.find(o => o.label === proposal?.task)?.score;
  const rejected = currentEvents.some(e => e.type === 'approval.owner' && !e.payload.approved);
  return <section className="scenario-workspace" aria-label={spec.name}>
    <header><small>{session.deskName ? `${session.deskName} · ` : ''}Simulated scenario · {assetSymbol}</small><h1>{spec.name}</h1><p>{spec.description}</p>
      {(session.position?.serial != null || session.uniswap?.id) && <p><small>Your real positions:{' '}
        {session.position?.serial != null && <a href={`https://hashscan.io/testnet/token/0.0.1310436/${session.position.serial}`} target="_blank" rel="noreferrer">SaucerSwap #{session.position.serial} ↗</a>}
        {session.position?.serial != null && session.uniswap?.id ? ' · ' : ''}
        {session.uniswap?.id && <a href={`https://app.uniswap.org/positions/v3/ethereum_sepolia/${session.uniswap.id}`} target="_blank" rel="noreferrer">Uniswap #{session.uniswap.id} ↗</a>}
        . The scenario below is simulated.</small></p>}</header>
    {run.id === 'flow' && <label>Destination quote <select value={run.divergent ? 'divergent' : 'aligned'} onChange={event => {
      const next = { ...first, divergent: event.target.value === 'divergent' };
      update({ ...session, first: next, run: advanceMarketCase(next) });
    }}><option value="aligned">Aligned</option><option value="divergent">5% divergent</option></select></label>}
    <p><small>Opening price {number(run.base)} · {session.source} · {new Date(run.observedAt).toISOString()} · virtual starting capital {number(run.initial.capital)} ({session.hasSetupCapital ? 'desk setup' : 'demo default'})</small></p>
    <div className="scenario-step"><strong>Step {run.steps.length} of {spec.moves.length}</strong>
      {run.steps.length < spec.moves.length && <button disabled={!!run.desk.pending} onClick={() => setRun(advanceMarketCase)}>Next step</button>}
      <button onClick={() => setRun(() => first)}>Reset to opening price</button></div>
    {step && <section aria-live="polite">
      <p>Scenario price <b>{number(step.price)}</b> · modeled hourly volatility <b>{number(step.vol * 100)}%</b>
      {run.id === 'flow' && <> · Uniswap quote <b>{run.divergent ? '5% divergent' : 'aligned'}</b></>}</p>
      <h2>Agent decisions</h2><small>Deterministic simulation · this step</small>
      <p><b>Analyst</b> · {currentEvents.filter(e => e.type === 'proposal').map(e => e.payload.task).join(' → ') || 'Reviewing alternatives'}</p>
      {score && <details open><summary>Quant · projected gain over keeping the position</summary>
        <ul>{score.payload.options.map(o => <li key={o.label}>{o.label} <b>{number(o.score)}</b></li>)}</ul></details>}
      {risk.map(e => <p key={e.id}><b>Risk Officer · {e.payload.status}</b> · {e.payload.action}. {e.payload.reason}</p>)}
      {run.desk.pending ? <div className="pressure-actions"><span>Owner approval requested · Executor waiting</span>
        <button onClick={() => setRun(r => decideMarketCase(r, true))}>Approve simulated action</button>
        <button onClick={() => setRun(r => decideMarketCase(r, false))}>Reject simulated action</button></div>
        : <p><b>Executor</b> · {receipt ? 'Simulated fill · ' + receipt.payload.action : currentEvents.some(e => e.type === 'approval.owner' && !e.payload.approved) ? 'Owner rejected the action.' : 'No action submitted.'}</p>}
      <p>Review this proposal · <b>{proposal?.task ?? 'Keep the position'}</b></p>
      <ScenarioReview input={{ scenario: run.id, asset: assetSymbol, step: run.steps.length, opening: run.base,
        price: step.price, volatility: step.vol, divergenceBps: run.divergent ? 500 : 0,
        action: proposal?.action ?? 'keep', status: verdict?.status === 'VETO' ? 'vetoed' : rejected ? 'rejected' :
          run.desk.pending ? 'pending' : receipt ? 'filled' : 'held', score: selectedScore,
        value: totals.value, hold: totals.hold, venueCap: run.guardrail.maxVenueShare, actionCap: run.guardrail.maxActionShare }} />
      <p>Simulated LP and vault value {number(totals.value)} · holding the starting assets {number(totals.hold)}</p>
    </section>}
  </section>;
}
