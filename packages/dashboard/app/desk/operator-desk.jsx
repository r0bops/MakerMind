'use client';

import { useCallback, useEffect, useState } from 'react';
import { Logo, PoweredByHedera, fonts } from '../brand';
import Scene from './scene';
import OperatorPaper from './operator-paper';
import OperatorConversation from './operator-conversation';
import OperatorLiquidity from './operator-liquidity';
import { ASSETS } from '../../lib/assets';
import { PriceChart } from './chart';
import { useMarketReading } from './market-reading';

function balance(amount) {
  if (amount == null) return 'Awaiting account read';
  const digits = amount.padStart(9, '0');
  const fraction = digits.slice(-8).replace(/0+$/, '');
  return digits.slice(0, -8) + (fraction ? '.' + fraction : '') + ' ℏ';
}

export default function OperatorDesk() {
  const [desk, setDesk] = useState(null);
  const [error, setError] = useState('');
  const [chosenPanel, setPanel] = useState(null);
  const panel = chosenPanel ?? (desk?.network === 'mainnet' ? 'Liquidity' : 'Wallets');
  const [book, setBook] = useState(null);
  const [paperBusy, setPaperBusy] = useState(false);
  const [paperEvents, setPaperEvents] = useState([]);
  const [chainMessage, setChainMessage] = useState(null);
  const event = paperBusy ? paperEvents.at(-1) : chainMessage && {
    role: chainMessage.body.role, status: chainMessage.body.action ?? chainMessage.body.verdict, to: chainMessage.body.to,
  };
  const activeRole = event?.role;
  const recipient = { Quant: 'Analyst', Analyst: 'Risk Officer', 'Risk Officer': 'Executor', Executor: 'Hub' };
  const paperFlow = event && !['Scoring', 'Reading price', 'Reviewing', 'Checking'].includes(event.status) ? {
    from: event.role, to: event.to ?? recipient[event.role], label: event.status, kind: event.status === 'VETO' ? 'veto' : 'info',
  } : null;
  const paperMode = panel === 'Paper trading' && desk?.network === 'mainnet';
  const paperStep = book?.history.at(-1);
  const [asset, setAsset] = useState('nvda');
  const reference = useMarketReading(panel === 'Market price', asset);
  const [selected, select] = useState('Analyst');
  const inspectMessage = useCallback(msg => {
    setChainMessage(msg);
    if (msg) select(msg.body.role);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function read() {
      try {
        const response = await fetch('/operator-state', { cache: 'no-store', signal: controller.signal });
        if (!response.ok || response.redirected) throw new Error();
        const state = await response.json();
        setDesk(state); setError('');
        if (state.network === 'mainnet' && new URLSearchParams(location.search).get('panel') === 'paper') setPanel(prev => prev ?? 'Paper trading');
        if (state.pending) timer = setTimeout(read, 1000);
      } catch {
        if (!controller.signal.aborted) setError('Could not load the saved desk. Return to agent settings to check the profile.');
      }
    }
    read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, []);
  const result = desk?.result;
  const roles = paperMode ? [
    ['Analyst', 'analyst', paperStep?.analyst || desk.analyst, paperStep?.choice, paperStep && 'Selected ' + paperStep.choice + ' for the simulated inventory.'],
    ['Quant', 'quant', 'Projected USDC versus holding', paperStep && 'Scored', paperStep?.scores.map(s => s.id + ' ' + s.gain.toFixed(6)).join(' · ')],
    ['Risk Officer', 'risk', paperStep?.reviewer || desk.reviewer, paperStep?.verdict, paperStep?.reason],
    ['Executor', 'executor', 'Paper ledger', paperStep && (paperStep.filled ? 'Paper fill' : 'No fill'), paperStep && (paperStep.filled ?
      'Ledger change: ' + paperStep.wethChange.toFixed(8) + ' WETH, ' + paperStep.usdcChange.toFixed(6) + ' USDC.' : 'Balances carried forward.')],
  ] : [
    ['Analyst', 'analyst', desk?.analyst, result?.proposal?.action, result?.proposal?.reason],
    ['Risk Officer', 'risk', desk?.reviewer, result?.risk?.verdict, result?.risk?.reason],
    ['Quant', 'quant', 'Historical simulation', 'Replay', 'Compare the recorded USDC and HIMS strategies, or run the fee-adjusted replay for this profile.'],
    ['Executor', 'executor', 'Agent execution', 'Disabled', desk?.network === 'mainnet' ? 'Liquidity actions require a wallet signature. A Hedera vault mint also requires its exact owner approval.' : 'No transaction submission is enabled for this profile.'],
  ];
  const displayedRoles = chainMessage && paperMode && !paperBusy ? roles.map(([name, tone, who]) => {
    if (name !== chainMessage.body.role) return [name, tone, who, '', ''];
    return [name, tone, chainMessage.account, event.status, 'HCS #' + chainMessage.sequence + ' → ' + chainMessage.body.to];
  }) : paperMode && paperBusy ? roles.map(([name, tone, who]) => {
    const event = paperEvents.findLast(entry => entry.role === name);
    return [name, tone, who, event?.status ?? 'Waiting', event?.detail ?? 'Waiting for this run.'];
  }) : roles;
  const current = displayedRoles.find(([role]) => role === selected);
  const waiting = paperMode ? (paperBusy ? 'Running the paper step…' : 'Run a paper step to see this role’s decision.') : desk?.pending ? 'Running the saved agents…' : 'Run your agents to read the accounts and get their decision.';
  const action = result?.proposal?.action;
  const risk = result?.risk?.verdict;
  const needsReview = action === 'ESCALATE' || risk === 'ESCALATE';
  let decisionTitle = 'My liquidity desk';
  if (result) {
    if (risk === 'VETO') decisionTitle = 'Proposal vetoed';
    else if (needsReview) decisionTitle = 'Review needed';
    else if (action === 'HOLD') decisionTitle = 'Hold position';
    else decisionTitle = action;
  }
  return <main className={'desk3 verified-mode operator-workspace ' + fonts}>
    <section className="world">
      <header className="hud top"><Logo size={24} /><nav className="modes" aria-label="Desk views">
        <a href="/desk" aria-current="page">My desk</a><a href="/desk?mode=depeg">USDC depeg</a><a href="/desk?mode=hims">HIMS squeeze</a>
      </nav><a className="setup" href="/agents">Agent settings</a><PoweredByHedera /></header>
      <Scene operatorView view={{ verified: true, venues: [], idleHoldings: { hasFunds: false }, active: activeRole, flow: paperFlow }} focus={null}>
        {displayedRoles.map(([role, tone, , status]) => <button key={role} className={'tag3 agent ' + tone + (role === activeRole ? ' paper-active' : '')} data-anchor={'agent:' + role}
          onClick={() => select(role)} aria-label={'Inspect ' + role}><b>{role}</b><small>{status || 'Awaiting read'}</small></button>)}
        <div data-anchor="agent:Owner" className="tag3 agent owner"><b>Owner</b><small>{result?.owner ?? desk?.owner}</small></div>
        <div data-anchor="agent:Hub" className="tag3 agent hub"><b>Operator</b><small>Local decision</small></div>
        <div className="venue-labels">{[['saucerswap', 'SaucerSwap'], ['robinhood', 'Robinhood'], ['uniswap', 'Uniswap'], ['vault', 'Vault']].map(([id, name]) =>
          <div key={id} className="tag3 venue" data-align="above" data-anchor={'venue:' + id}><b>{name}</b><small>{id === 'vault' ? 'No mandate' : (desk?.network === 'mainnet' && ['uniswap','saucerswap'].includes(id) ? 'Position lookup' : 'No allocation measured')}</small></div>)}</div>
      </Scene>
      <div className="chartdock"><nav className="modes small" aria-label="Desk panels">
        {(desk?.network === 'mainnet' ? ['Liquidity', 'Paper trading', 'Wallets', 'Market price'] : ['Wallets', 'Market price']).map(name => <button type="button" key={name} disabled={paperBusy} className={name === panel ? 'on' : ''} aria-pressed={name === panel} onClick={() => setPanel(name)}>{name}</button>)}
      </nav>{paperMode ? <OperatorPaper desk={desk} book={book} setBook={setBook} onBusy={setPaperBusy} onEvents={setPaperEvents}/> : panel === 'Liquidity' && desk?.network === 'mainnet' ? <OperatorLiquidity desk={desk} /> : panel === 'Market price' ? <section className="operator-market">
        <label>Market reference <select value={asset} onChange={e => setAsset(e.target.value)}>{Object.values(ASSETS).map(item => <option key={item.id} value={item.id}>{item.symbol}</option>)}</select></label>
        {reference.chart ? <><PriceChart {...reference.chart} /><p>{reference.market.stale || reference.error ? 'Cached' : 'Observed'} · {new Date(reference.market.at).toLocaleString()} · {reference.market.source}</p></> :
          <p role="status">{reference.error || 'Reading market candles…'}</p>}
      </section> : <section className="positioncard">
        <p className="position-badge">Hedera {desk?.network} · read-only</p><h1>{decisionTitle}</h1>
        {result && <div className="operator-outcome"><p>{risk === 'VETO' || risk === 'ESCALATE' ? result.risk.reason : result.proposal.reason}</p>
          <div className="decision-actions"><a href="/desk?mode=depeg">Watch a replay →</a>
          {desk.network === 'testnet' && <a href="/agents?edit=custody#custody">Choose custody account</a>}</div></div>}
        {desk && <div className="lp-overview">{[
          ['Owner', result?.owner ?? desk.owner, result?.ownerBalanceTinybar],
          ['Agent', result?.agent ?? desk.agent, result?.agentBalanceTinybar],
        ].map(([label, id, amount]) => <div key={label}><h3>{label} wallet</h3><strong>{balance(amount)}</strong>
          {id ? <a href={'https://hashscan.io/' + desk.network + '/account/' + encodeURIComponent(id)} target="_blank" rel="noreferrer">{id} ↗</a> : <p>Owner-only observation</p>}</div>)}</div>}
        {desk?.custody && <p>Observed LP custody · {desk.custody}</p>}
        {error || desk?.error ? <p role="alert">{error || desk.error}</p> : !result && <p role="status">{desk ? waiting : 'Loading your desk…'}</p>}
        {desk?.funding && <a href={desk.funding}>Check agent funding →</a>}
        {desk && <form method="post" action="/desk/refresh"><input type="hidden" name="revision" value={desk.revision}/>
          <button className="lp-open" disabled={desk.pending}>{desk.pending ? 'Running agents…' : result ? 'Run agents again' : 'Run agents'}</button></form>}
      </section>}</div>
      <footer className="hud bottom"><a className="stat" href="/agents?edit=reserve#reserve">Agent reserve <b>{desk?.reserve ?? '—'} ℏ</b></a>
        <span className="stat">{paperMode ? 'Execution' : 'Agent execution'} <b>{paperMode ? 'Paper ledger' : 'Disabled'}</b></span>
        <a className="setup" href="/execution">Recorded execution</a>
        {desk?.replay && <a className="setup" href={desk.replay}>Fee-adjusted replay · ${desk.fee} per exit</a>}</footer>
    </section>
    <aside className="talk"><header><b>Decision trail</b><small>{chainMessage ? 'HCS · mainnet replay' : paperMode ? 'Paper trading · simulated' : 'Current operator run'}</small></header>
      <ol>{(paperMode ? [displayedRoles[1], displayedRoles[0], ...displayedRoles.slice(2)] : roles.slice(0,2)).map(([role,tone,,status,reason]) => <li className={tone + (role === activeRole ? ' paper-active' : '')} key={role}><b>{role}{status && ' · ' + status}</b><p>{reason || (desk?.error ? 'Run unavailable' : waiting)}</p></li>)}</ol>
      <section className="operator-worker"><label htmlFor="worker">Inspect agent</label>
        <select id="worker" value={selected} onChange={e => select(e.target.value)}>{roles.map(([role]) => <option key={role}>{role}</option>)}</select>
        <strong>{current[2]}</strong>{selected === 'Quant' || selected === 'Executor' ? <p>{current[4]}</p> : <p>{current[3] ? 'Latest verdict · ' + current[3] : waiting}</p>}</section>
      {paperMode && <OperatorConversation key={desk.revision} desk={desk} book={book} selected={selected} paperBusy={paperBusy} onMessage={inspectMessage}/>}
    </aside>
  </main>;
}
