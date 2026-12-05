'use client';

import { useEffect, useRef, useState } from 'react';

const key = 'makermind.pressure.testnet.530.run';
const url = '/api/desk/pressure/trade';

export function usePressureTrade() {
  const [intent, setIntent] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(key));
      if (stored?.block && stored.bps) setIntent(stored);
    } catch { /* Empty local journal. */ }
  }, []);
  useEffect(() => {
    if (!intent || busy) return;
    let stopped = false, timer;
    const check = async () => {
      try {
        const response = await fetch(url + '?block=' + encodeURIComponent(intent.block), { cache: 'no-store' });
        const data = await response.json();
        if (stopped) return;
        if (!response.ok) throw new Error(data.error);
        setResult(data); if (data.status !== 'unsubmitted') setError('');
        if (['confirmed', 'failed', 'unsubmitted'].includes(data.status)) return;
      } catch (e) { if (stopped) return; setError(e.message || 'Could not check the transaction.'); }
      timer = setTimeout(check, 3000);
    };
    check();
    return () => { stopped = true; clearTimeout(timer); };
  }, [intent, busy]);

  async function submit(quote) {
    if (sending.current) return;
    const request = { block: quote.block, bps: quote.bps };
    if (intent && !['confirmed','failed','unsubmitted'].includes(result?.status) && intent.block !== request.block) return;
    sending.current = true;
    setBusy(true); setError('');
    try {
      localStorage.setItem(key, JSON.stringify(request));
      setIntent(request); setResult({ status: 'pending' });
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setResult(data);
    } catch (e) { setError(e.message || 'Request interrupted. Checking the journal.'); }
    finally { sending.current = false; setBusy(false); }
  }
  return { result, intent, error, busy, submit };
}

export function PressureChart({ baseline, quote, trade }) {
  const receipt = trade.result?.status === 'confirmed' ? trade.result : null;
  if (!baseline && !receipt) return <p className="chartcard">Reading the SaucerSwap pool price…</p>;
  const opening = Number(baseline?.before ?? receipt.before);
  const newest = receipt && (!baseline || BigInt(receipt.block) >= BigInt(baseline.block)) ? receipt : null;
  const observed = Number(newest?.price ?? opening);
  const prices = [opening, observed, Number(receipt?.before ?? opening), Number(receipt?.price ?? opening), ...(quote ? [Number(quote.target)] : [])];
  const min = Math.min(...prices), max = Math.max(...prices);
  const pad = Math.max((max - min) * 0.2, opening * 0.0005);
  const y = price => 78 - 60 * (price - min + pad) / (max - min + 2 * pad);
  return <figure className="chartcard"><figcaption><b>SaucerSwap · mmrUSD per mmrUSDC</b></figcaption>
    <svg viewBox="0 0 480 108" role="img" aria-label="Testnet pool price and requested buy target">
      <g aria-label="Pool price scale">{[0, 1, 2, 3, 4].map(index => {
        const price = min - pad + (max - min + 2 * pad) * index / 4;
        return <g key={index}><line x1="16" x2="375" y1={y(price)} y2={y(price)} className="grid" />
          <text x="386" y={y(price) + 3} className="axis">{price.toFixed(5)}</text></g>;
      })}</g>
      <text x="10" y="101" fill="#b5b7be" fontSize="12">Quote block {baseline?.block ?? receipt.beforeBlock}</text>
      {quote && <line x1="25" x2="375" y1={y(opening)} y2={y(Number(quote.target))} stroke="#efb66b" strokeDasharray="5 4" />}
      {receipt && <line x1="25" x2="375" y1={y(Number(receipt.before))} y2={y(Number(receipt.price))} stroke="#8fdcb0" strokeWidth="2" />}
      <circle cx="25" cy={y(opening)} r="4" fill="#b5b7be" />
      {receipt && <circle cx="375" cy={y(Number(receipt.price))} r="4" fill="#8fdcb0" />}
    </svg>
    <p>Observed pool price <b>{newest?.price ?? baseline.before}</b> · block {newest?.block ?? baseline.block}</p>
    {quote && <p>Requested target {quote.target}</p>}
    {receipt && <p>Swap event price {receipt.executionPrice} · <a href={receipt.url} target="_blank" rel="noreferrer">Testnet receipt ↗</a></p>}
  </figure>;
}
