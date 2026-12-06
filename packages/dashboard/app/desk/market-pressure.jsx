'use client';

import { FundedEvaluation } from './funded-evaluation';
import ScenarioReview from './scenario-review';
import { MARKET_CASES } from '../../lib/market-scenarios';
import { useCallback, useEffect, useRef, useState } from 'react';

async function readPressure(bps, baseline, signal) {
  const params = new URLSearchParams({ bps: String(bps) });
  if (baseline) params.set('block', baseline.block);
  const response = await fetch(`/api/desk/pressure?${params}`, { cache: 'no-store', signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Quote unavailable. Try again.');
  if (baseline && (data.block !== baseline.block || data.before !== baseline.before || data.bps !== bps)) {
    throw new Error('The quote does not match the starting price. Try again.');
  }
  return data;
}

export function BuyPressure({ initialBps, baseline, setBaseline, quote: lastQuote, setQuote, trade, onReset }) {
  const request = useRef(null);
  const [bps, setBps] = useState(initialBps || lastQuote?.bps || 0);
  const quote = lastQuote?.bps === bps ? lastQuote : null;
  const [startBps] = useState(initialBps);
  const started = useRef(false);
  const pending = trade.busy || (trade.intent && !['confirmed','failed','unsubmitted'].includes(trade.result?.status));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const read = useCallback(async (size, anchor) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const data = await readPressure(size, anchor, controller.signal);
      if (controller.signal.aborted) return;
      if (size) setQuote(data);
      else setBaseline(data);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure.message || 'Price unavailable. Try again.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [setBaseline, setQuote]);

  useEffect(() => {
    return () => request.current?.abort();
  }, []);
  useEffect(() => {
    if (!baseline) read(0, null);
  }, [baseline, read]);

  useEffect(() => {
    if (baseline && startBps && !started.current) {
      started.current = true;
      read(startBps, baseline);
    }
  }, [baseline, startBps, read]);

  function reset() {
    request.current?.abort();
    setBusy(false);
    setError('');
    setBps(0);
    setQuote(null);
    onReset();
  }

  const confirmed = trade.result?.status === 'confirmed' ? trade.result : null;
  const sameTrade = trade.intent?.block === baseline?.block && trade.intent?.bps === bps && trade.intent != null;
  const reviewStatus = sameTrade && pending ? 'pending' : sameTrade && confirmed ? 'confirmed' :
    sameTrade && trade.result?.status === 'failed' ? 'failed' : !quote ? 'waiting' : quote.reached ? 'quoted' : 'capped';
  const observedMove = confirmed && Number(confirmed.before) > 0
    ? (Number(confirmed.price) - Number(confirmed.before)) / Number(confirmed.before) : null;
  return <section className="pressure-panel" aria-label="Hedera buy pressure"><small>Market scenario · Hedera testnet</small><h2>Buy pressure</h2>
    <p>{MARKET_CASES.buy.description}</p>
    {baseline ? <>
      <dl aria-live="polite">
        <dt>Opening pool price</dt><dd>{baseline.before}</dd>
        {quote && <><dt>Requested target</dt><dd>{quote.target}</dd></>}
      </dl>
      <small>mmrUSD per mmrUSDC · <a href={`https://hashscan.io/testnet/block/${baseline.block}`} target="_blank" rel="noreferrer">Block {baseline.block}</a></small>
      {!quote && <p>Starting inventory · {baseline.inventoryBefore.base} mmrUSDC and {baseline.inventoryBefore.quote} mmrUSD</p>}
      <div className="pressure-actions" role="group" aria-label="Scenario targets">
        {[300, 500].map(size => <button key={size} type="button" aria-pressed={bps === size} disabled={pending}
          onClick={() => { setBps(size); setQuote(null); read(size, baseline); }}>+{size / 100}%</button>)}
      </div>
      <label htmlFor="price-shock">Target price rise <strong>+{bps / 100}%</strong></label>
      <input id="price-shock" type="range" min="0" max="500" step="5" value={bps} disabled={busy} onChange={e => {
        const next = Number(e.target.value);
        if (!next) return reset();
        setBps(next); setQuote(null); setError('');
      }} />
      <div className="pressure-actions">
        <button type="button" onClick={() => read(bps, baseline)} disabled={busy || !bps}>{busy ? 'Checking the pool…' : 'Quote buy'}</button>
        <button type="button" onClick={reset}>Refresh pool price</button>
      </div>
    </> : busy ? <p role="status">Reading the starting price from Hedera…</p> :
      <button type="button" onClick={() => read(0, null)}>Retry starting price</button>}
    <section aria-label="Buy pressure agent decisions"><h3>Agent decisions</h3>
      <p><b>Analyst and Risk Officer</b> · The trader wallet submits the swap. A confirmed buy triggers a separate review of the LP position.</p>
      <p><b>Quote engine</b> · {quote ? quote.reached ? 'The target fits the input cap.' : 'The target exceeds the quoted input cap.' : 'Waiting for a target quote.'}</p>
      <p><b>Trader executor</b> · {pending ? 'Awaiting network confirmation.' : trade.result?.status === 'failed' ? 'Submission failed.' : confirmed ? 'Last buy confirmed on Hedera testnet.' : 'No swap submitted.'}</p>
      {baseline && <ScenarioReview input={{ scenario: 'buy', asset: 'mmrUSDC', opening: Number(baseline.before),
        price: Number(sameTrade && confirmed ? confirmed.price : baseline.before), block: Number(sameTrade && confirmed ? confirmed.block : baseline.block), targetBps: bps,
        action: 'buy', status: reviewStatus, size: quote ? Number(quote.quotedInput) : undefined }} />}
    </section>
    {error && <p role="alert">{error}</p>}
    {quote && <section aria-live="polite">
      <h3>{quote.reached ? 'Target reached in simulation' : 'Input cap reached'}</h3>
      <p>{quote.quotedInput} mmrUSD buys {quote.output} mmrUSDC in the simulation.</p>
      <p>Position #{quote.position} is {quote.inventoryBefore.inRange ? 'in range' : 'out of range'} at this block. {quote.reached ? `It would be ${quote.inventoryAfter?.inRange ? 'in range' : 'out of range'} after the swap.` : `The ${quote.cap} mmrUSD cap could not confirm the target price of ${quote.target}.`}</p>
      {quote.inventoryAfter && <dl aria-label="Simulated LP inventory, excluding fees">
        <dt>LP inventory · mmrUSDC</dt><dd>{quote.inventoryBefore.base} → {quote.inventoryAfter.base}</dd>
        <dt>LP inventory · mmrUSD</dt><dd>{quote.inventoryBefore.quote} → {quote.inventoryAfter.quote}</dd>
      </dl>}
      {quote.reached && <><p>Spend up to {quote.quotedInput} mmrUSD from the demo trader. Network fee cap 6 HBAR.</p>
        <button type="button" disabled={pending || !quote.tradingEnabled || trade.result?.status === 'confirmed' && trade.intent?.block === quote.block}
          onClick={() => trade.submit(quote)}>Run scenario on Hedera testnet</button>
        {!quote.tradingEnabled && <p>The operator has not enabled funded trading on this server.</p>}</>}
    </section>}
    {trade.error && <p role="alert">{trade.error}</p>}
    {pending && <p role="status">Checking Hedera confirmation {trade.result?.txId}</p>}
    {trade.result?.status === 'pending' && trade.result.canRetry && <button disabled={trade.busy} onClick={() => trade.submit(trade.intent)}>Retry same transaction</button>}
    {trade.result?.status === 'failed' && <p role="alert">Transaction failed · {trade.result.reason}</p>}
    {confirmed && <section aria-label="Last confirmed scenario">
      <h3>Last confirmed buy</h3>
      <p>Pool price {confirmed.before} → {confirmed.price}
        {observedMove !== null && <> ({observedMove.toLocaleString('en-US', { style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 2 })})</>}.
        {' '}Measured between blocks {confirmed.beforeBlock} and {confirmed.block}.</p>
      <p>Position #530 inventory · {confirmed.inventory.base} mmrUSDC and {confirmed.inventory.quote} mmrUSD.</p>
      {confirmed.evaluationRequestId && <FundedEvaluation key={confirmed.evaluationRequestId} linkedRequestId={confirmed.evaluationRequestId} />}
    </section>}
  </section>;
}
