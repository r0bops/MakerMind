'use client';

import { useState } from 'react';
import { formatUnits } from 'ethers';
import fixture from '../../../decision/fixtures/saucerswap-replay.json';
import { createShadowReport } from '../../../decision/shadow-report.mjs';

const scenarios = { 'weekend-shock': 'Weekend price shock', 'quiet-market': 'Quiet market' };
const reasons = { MANDATE_SIZE_LIMIT: 'Exceeds your reduction limit', EMPTY_REDUCTION: 'Below the position’s minimum unit' };
const format = (amount) => Number(formatUnits(amount, 6)).toFixed(4);
const delta = (amount) => amount > 0n ? '+' + format(amount) : format(amount);
const label = (alternative) => alternative.reduceBps ? `Reduce liquidity by ${alternative.reduceBps / 100}%` : 'Keep position';

function shareText(report) {
  return [
    'MakerMind shadow report',
    `${scenarios[report.scenario]} · ${report.horizonSeconds / 3600}-hour simulation from Hedera testnet block ${report.snapshotBlock}, serial ${report.serial}.`,
    `Maximum liquidity reduction ${report.maxReductionBps / 100}%.`,
    `Holding the same assets · ${formatUnits(report.holding.terminalValue, 6)} USDC.`,
    `Your strategy · ${label(report.lpStrategy)} · ${formatUnits(report.lpStrategy.terminalValue, 6)} USDC.`,
    `MakerMind · ${label(report.makerMind)} · ${formatUnits(report.makerMind.terminalValue, 6)} USDC.`,
    'Modeled prices, fees and execution costs. Testnet snapshot with team-issued tSTOCK.',
  ].join('\n');
}

export default function ShadowReport() {
  const [scenario, setScenario] = useState('weekend-shock');
  const [limit, setLimit] = useState('60');
  const [strategy, setStrategy] = useState('keep-position');
  const [copyStatus, setCopyStatus] = useState('');
  const validLimit = /^\d{1,3}(?:\.\d{1,2})?$/.test(limit) && Number(limit) <= 100;
  const report = validLimit ? createShadowReport(fixture, { scenarioId: scenario, strategyId: strategy,
    maxReductionBps: Math.round(Number(limit) * 100) }) : null;
  const update = (setter) => (event) => { setter(event.target.value); setCopyStatus(''); };

  async function copy() {
    try {
      await navigator.clipboard.writeText(shareText(report));
      setCopyStatus('Copied report summary.');
    } catch {
      setCopyStatus('Clipboard unavailable. You can select and copy the results.');
    }
  }

  return <>
    <header className="topbar">
      <div className="shell topbar-inner shadow-topbar">
        <a href="/" className="brand" aria-label="MakerMind home"><span className="brand-mark" aria-hidden="true"><i /><i /><i /></span> MakerMind</a>
        <nav className="navigation" aria-label="MakerMind"><a href="/desk?manage=vault">Owner dashboard</a><a href="/shadow-report" aria-current="page" className="nav-active">Shadow report</a></nav>
      </div>
    </header>
    <main className="shell main shadow-main">
      <div className="page-head shadow-heading"><div><h1>Shadow report</h1>
        <p>Compare a modeled liquidity decision with your strategy and holding the same assets.</p></div></div>
      <div className="shadow-grid">
        <section className="card shadow-inputs" aria-labelledby="shadow-inputs-heading">
          <h2 id="shadow-inputs-heading">Your constraints</h2>
          <label htmlFor="shadow-scenario">Market scenario</label>
          <select id="shadow-scenario" value={scenario} onChange={update(setScenario)}>
            {Object.entries(scenarios).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <label htmlFor="shadow-limit">Maximum liquidity reduction (%)</label>
          <input id="shadow-limit" value={limit} type="text" inputMode="decimal" maxLength={6} onChange={update(setLimit)}
            aria-invalid={!validLimit} aria-describedby={validLimit ? 'shadow-limit-help' : 'shadow-limit-error'} />
          {validLimit ? <p id="shadow-limit-help">Applies to MakerMind’s recommendation.</p> :
            <p id="shadow-limit-error" role="alert">Enter a percentage from 0 to 100, with up to two decimal places.</p>}
          <label htmlFor="shadow-strategy">Your strategy in this scenario</label>
          <select id="shadow-strategy" value={strategy} onChange={update(setStrategy)}>
            {fixture.actions.map((action) => <option key={action.id} value={action.id}>{label(action)}</option>)}
          </select>
        </section>
        <section className="card shadow-results" aria-labelledby="shadow-results-heading">
          <div className="shadow-result-head"><div><h2 id="shadow-results-heading">Modeled ending values</h2>
            <p>{report ? report.horizonSeconds / 3600 : 24} hours · SaucerSwap V2 USDC / tSTOCK</p></div>
            <button type="button" className="button secondary" disabled={!report} onClick={copy}>Copy summary</button>
          </div>
          {report ? <>
            <table className="shadow-comparison">
              <thead><tr><th scope="col">Strategy</th><th scope="col">Ending value (USDC)</th><th scope="col">Vs holding (USDC)</th></tr></thead>
              <tbody>
                <tr><th scope="row">Holding <small>Same starting assets</small></th><td>{format(report.holding.terminalValue)}</td><td>0.0000</td></tr>
                <tr><th scope="row">Your strategy <small>{label(report.lpStrategy)}{report.lpStrategy.veto === 'MANDATE_SIZE_LIMIT' && ' · Over your limit'}</small></th><td>{format(report.lpStrategy.terminalValue)}</td><td>{delta(report.lpStrategy.versusHold)}</td></tr>
                <tr><th scope="row">MakerMind <small>{label(report.makerMind)}</small></th><td>{format(report.makerMind.terminalValue)}</td><td>{delta(report.makerMind.versusHold)}</td></tr>
              </tbody>
            </table>
            <details className="shadow-alternatives"><summary>Decision and cost details</summary>
              <ul>{report.alternatives.map((alternative) => <li key={alternative.id}>
                <strong>{label(alternative)}</strong><span>{format(alternative.cost)} USDC modeled cost</span>
                <span>{reasons[alternative.veto] ?? alternative.veto ?? (alternative.id === report.makerMind.id ? 'Selected' : 'Allowed')}</span>
              </li>)}</ul>
            </details>
            <p className="shadow-source">Testnet position {report.serial} at <a href={`https://hashscan.io/testnet/block/${report.snapshotBlock}`}>block {report.snapshotBlock}</a>. tSTOCK is a team-issued mock asset. Prices, fees and costs in this scenario are modeled.</p>
          </> : <p className="shadow-source">Enter a valid reduction limit to see the result.</p>}
          {copyStatus && <p className="shadow-source" role="status">{copyStatus}</p>}
        </section>
      </div>
    </main>
  </>;
}
