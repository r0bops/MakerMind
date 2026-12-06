'use client';

import { useEffect, useRef, useState } from 'react';

const number = n => Number(n).toLocaleString('en-US', { maximumFractionDigits: 8 });
const priceText = n => Number(n).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const blockUrl = block => 'https://mainnet-public.mirrornode.hedera.com/api/v1/blocks/' + block;
const scenarios = { ethDemand: 'ETH news · payment pilot (+3%)', ethDelay: 'ETH news · upgrade delay (−5%)', flat: 'Flat market', up: 'Buying pressure (+5%)', down: 'Selling pressure (−5%)', stale: 'Stale price' };

function PaperChart({ book, mark }) {
  const prices = book.history.map(row => row.price);
  if (book.step === prices.length) prices.unshift(book.openingPrice);
  if (mark !== book.price) prices.push(mark);
  const min = Math.min(book.openingPrice, ...prices) * 0.995, max = Math.max(book.openingPrice, ...prices) * 1.005;
  const x = i => 8 + 284 * i / Math.max(1, prices.length - 1);
  const y = p => 65 - 57 * (p - min) / (max - min);
  return <figure className="paper-chart"><figcaption><span>Paper WETH / USDC</span><strong>{priceText(mark)}</strong></figcaption>
    <svg viewBox="0 0 300 72" role="img" aria-label={'Opening price ' + number(book.openingPrice) + ' USDC. Current scenario ' + number(mark) + ' USDC.'}>
      <path d={'M8 ' + y(book.openingPrice) + ' H292'} stroke="#68746d" strokeDasharray="3 4"/>
      <polyline points={prices.map((p, i) => x(i) + ',' + y(p)).join(' ')} fill="none" stroke="#91deb1" strokeWidth="2"/>
      <circle cx={x(prices.length - 1)} cy={y(mark)} r="3" fill="#91deb1"/>
    </svg></figure>;
}

async function readStep(response, onEvent, signal, waitForResult) {
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '', book;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += value;
      let end;
      while ((end = pending.indexOf('\n')) >= 0) {
        signal.throwIfAborted();
        const event = JSON.parse(pending.slice(0, end));
        pending = pending.slice(end + 1);
        if (event.error) throw new Error(event.error);
        if (event.book) book = event.book;
        if (event.role) {
          onEvent(event);
          // Keep fast rule-based results readable. Only display events the server emitted.
          if (!['Scoring', 'Reading price', 'Reviewing', 'Checking'].includes(event.status)) await waitForResult();
        }
      }
    }
    if (!book) throw new Error('Connection interrupted. Reopen Paper trading to check the saved step.');
    return book;
  } finally { reader.releaseLock(); }
}

export default function OperatorPaper({ desk, book, setBook, onBusy, onEvents }) {
  const [scenario, setScenario] = useState('cycle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [progress, setProgress] = useState('');
  const [currentEvent, setCurrentEvent] = useState(null);
  const [currentNews, setCurrentNews] = useState(null);
  const runController = useRef(null);
  const stopAfterStep = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/desk-paper', { cache: 'no-store', signal: controller.signal }).then(async res => {
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      if (!controller.signal.aborted) { setBook(data.book); setLoaded(true); }
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => { controller.abort(); runController.current?.abort(); };
  }, [desk.revision, setBook]);
  async function run(watch) {
    if (runController.current) return;
    const controller = new AbortController(), { signal } = controller;
    runController.current = controller;
    stopAfterStep.current = false;
    setBusy(true); onBusy(true); setError(''); setCurrentEvent(null); setCurrentNews(null); onEvents([]);
    let current = book;
    let started, totalResults, seen = 0;
    const waitForResult = () => {
      const target = started + 20_000 * ++seen / totalResults;
      return new Promise(done => setTimeout(done, Math.max(0, target - performance.now())));
    };
    async function post(action, market) {
      const stream = action === 'step';
      const response = await fetch('/desk-paper', { method: 'POST', signal,
        headers: { Accept: stream ? 'application/x-ndjson' : 'application/json' },
        body: new URLSearchParams({ action, revision: desk.revision, book: current?.id || '', scenario: market || '' }) });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        if (Object.hasOwn(data, 'book')) setBook(data.book);
        throw new Error(data.error || 'Could not run this step. Reopen Paper trading and try again.');
      }
      if (!stream) return (await response.json()).book;
      return readStep(response, event => {
        setCurrentEvent(event);
        if (event.news) setCurrentNews(event.news);
        onEvents(events => [...events, event]);
      }, signal, waitForResult);
    }
    try {
      if (!current || !watch) {
        setProgress('Reading your wallet and the SaucerSwap opening price…');
        current = await post('snapshot'); setBook(current);
      }
      if (watch) {
        const markets = scenario === 'cycle' ? ['ethDemand', 'ethDelay', 'stale'] : [scenario];
        started = performance.now();
        totalResults = markets.length * 4;
        for (const [index, market] of markets.entries()) {
          if (stopAfterStep.current) break;
          signal.throwIfAborted();
          setProgress((index + 1) + '/' + markets.length + ' · ' + scenarios[market]);
          onEvents([]); setCurrentEvent(null); setCurrentNews(null);
          current = await post('step', market);
          setBook(current);
        }
      }
      setProgress('');
    } catch (e) { if (!signal.aborted) { setError(e.message); setProgress(''); } }
    finally {
      runController.current = null;
      if (!signal.aborted) { setBusy(false); onBusy(false); }
    }
  }
  const last = book?.history.at(-1);
  const news = busy ? currentNews : last?.news;
  const mark = news ? news.reference.price * (1 + news.move) : book?.price;
  const block = news?.reference.block ?? book?.walletBlock;
  const hosted = !desk.analyst?.startsWith('Rule-based') || !desk.reviewer?.startsWith('Rule-based');
  return <section className="positioncard operator-liquidity paper-panel" aria-label="Paper trading">
    <header className="paper-header"><h2>Paper trading</h2>
      <a href={'https://hashscan.io/mainnet/account/' + encodeURIComponent(desk.owner)} target="_blank" rel="noreferrer">Hedera mainnet ↗</a></header>
    {book ? <>
      <PaperChart book={book} mark={mark}/>
      <div className="paper-holdings" aria-label="Paper balances"><span>USDC <b>{number(book.inventory.usdc)}</b></span><span>WETH <b>{number(book.inventory.weth)}</b></span></div>
    </> : <p className="paper-intro">Watch the agents trade a paper copy of your wallet’s USDC and WETH.</p>}
    {news && <div className="paper-news"><div><small>Hypothetical headline</small><strong>{news.headline}</strong></div>
      <b>{news.move > 0 ? '+' : ''}{news.move * 100}%</b></div>}
    {busy ? <div className="paper-activity" role="status"><strong>{progress}</strong>
      {currentEvent && <span>{currentEvent.role} · {currentEvent.status}</span>}</div>
    : last && <div className="paper-outcome"><strong>{last.filled ? 'Paper ' + last.choice.toLowerCase() : 'No fill'} · {last.verdict}</strong>
      <span>{last.filled ? (last.wethChange > 0 ? '+' : '−') + number(Math.abs(last.wethChange)) + ' WETH' : last.reason}</span></div>}
    <div className="paper-controls"><select aria-label="Paper scenario" value={scenario} onChange={e => setScenario(e.target.value)} disabled={busy}>
      <option value="cycle">ETH news cycle</option>
      {Object.entries(scenarios).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
    </select>{busy && scenario === 'cycle' && currentEvent ?
      <button aria-label="Stop after this step" onClick={e => { stopAfterStep.current = true; e.currentTarget.disabled = true; }}>Stop after step</button> :
      <button className="watch-agents" disabled={busy || !loaded} onClick={() => run(true)}><span className="paper-play" aria-hidden="true"/>{busy ? 'Running…' : 'Run agents'}</button>}</div>
    {hosted && <small>Configured models may use API credits for {scenario === 'cycle' ? 'three decisions' : 'one decision'}.</small>}
    <div className="paper-foot"><details><summary>Run details</summary><div className="paper-details">
      <p>Fills are simulated. HBAR stays in your wallet. The ETH cycle runs a rally, a pullback and a stale-price check.</p>
      {book && <><p>Opening wallet · {number(book.opening.usdc)} USDC · {number(book.opening.weth)} WETH</p>
        <p>SaucerSwap opening mark {priceText(book.openingPrice)} USDC · <a href={blockUrl(book.marketBlock)} target="_blank" rel="noreferrer">Block {book.marketBlock} ↗</a></p></>}
      {news && <p>Observed {priceText(news.reference.price)} USDC/WETH at {new Date(news.reference.at).toLocaleTimeString()} → paper mark {priceText(mark)}.</p>}
      <p>Quant projects a further half-size move and models a 0.15% fee. Each trade is capped at 25% of paper value. Gas and price impact are excluded.</p>
      {last && <><p>Paper value {number(last.value)} USDC · gain vs holding {number(last.versusHold)} USDC</p>
        <ol>{[...book.history].reverse().map(row => <li key={row.step}>Step {row.step} · {scenarios[row.scenario]} · {row.filled ? row.choice : 'No fill'} · Risk {row.verdict}
          {row.news && <small> · {row.news.headline} (hypothetical) · {priceText(row.news.reference.price)} → {priceText(row.price)} USDC/WETH.</small>}</li>)}</ol></>}
      <button disabled={busy || !loaded} onClick={() => run(false)}>{book ? 'Reset from wallet balances' : 'Copy my wallet balances'}</button>
    </div></details>{block && <a href={blockUrl(block)} target="_blank" rel="noreferrer">Block {block} ↗</a>}</div>
    {error && <p role="alert">{error}</p>}
  </section>;
}
