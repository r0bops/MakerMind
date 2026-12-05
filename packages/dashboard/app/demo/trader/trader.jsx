'use client';

import { useCallback, useEffect, useState } from 'react';
import { Logo, PoweredByHedera, fonts } from '../../brand';
import { confirmReceipt, connectBrowserWallet } from '../../../lib/wallet';

const hashPattern = /^0x[0-9a-f]{64}$/i;
const journal = 'makermind.hedera.demo-trade';

export default function Trader() {
  const [plan, setPlan] = useState(null);
  const [wallet, setWallet] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(null);
  const [settled, setSettled] = useState('');

  const refresh = useCallback(async () => {
    try {
      const response = await fetch('/api/desk/demo/trader', { cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? 'Unable to quote the demo swap.');
      setPlan(body);
      setError('');
      return body;
    } catch (reason) { setError(reason.message); return null; }
  }, []);

  useEffect(() => {
    try {
      const transaction = JSON.parse(localStorage.getItem(journal) ?? 'null');
      if (hashPattern.test(transaction?.hash ?? '')) setPending(transaction);
    } catch { /* The quote is available without browser storage. */ }
    refresh();
  }, [refresh]);

  async function check(transaction) {
    const receipt = await confirmReceipt(transaction.hash);
    if (receipt.status === 'pending') return;
    try { localStorage.removeItem(journal); } catch { /* The receipt remains in this tab. */ }
    setPending(null);
    if (receipt.status === 'failed') { setError('The trader transaction failed.'); return; }
    if (transaction.kind === 'swap') setSettled(transaction.hash);
    else await refresh();
  }

  async function perform() {
    setBusy(true);
    setError('');
    try {
      if (!wallet) {
        const connected = await connectBrowserWallet();
        if (connected.address.toLowerCase() !== plan.wallet.toLowerCase()) throw new Error('Select the demo trader wallet.');
        setWallet(connected);
        return;
      }
      const updated = await refresh();
      if (!updated?.action || updated.action.data !== plan.action.data || updated.action.to !== plan.action.to) {
        throw new Error('The swap quote changed. Review the updated terms.');
      }
      const { provider, address } = wallet;
      const [chain, [selected]] = await Promise.all([
        provider.request({ method: 'eth_chainId' }), provider.request({ method: 'eth_accounts' }),
      ]);
      if (BigInt(chain) !== 296n || selected?.toLowerCase() !== updated.wallet.toLowerCase() || address.toLowerCase() !== updated.wallet.toLowerCase()) {
        throw new Error('Select the demo trader on Hedera testnet.');
      }
      const { to, data, gas, kind } = updated.action;
      const hash = await provider.request({ method: 'eth_sendTransaction', params: [{ from: address, to, data, gas, value: '0x0' }] });
      if (!hashPattern.test(hash)) throw new Error('The wallet did not return a transaction hash.');
      const transaction = { hash, kind };
      setPending(transaction);
      try { localStorage.setItem(journal, JSON.stringify(transaction)); } catch { /* Keep it in this tab. */ }
      await check(transaction);
    } catch (reason) { setError(reason.message); }
    finally { setBusy(false); }
  }

  return <main className={`onboard demo-page ${fonts}`}>
    <header><Logo size={22} /><PoweredByHedera /></header>
    <div className="demo-frame">
      <nav className="demo-links" aria-label="Demo navigation"><a href="/demo">Testnet walkthrough</a><a href="/demo/funding">Fund the LP vault</a></nav>
      <section className="demo-intro">
        <span className="demo-label">Trader · Hedera testnet</span>
        <h1>Swap on SaucerSwap</h1>
        <p>Trade 0.5 mmrUSDC for mmrUSD in the same pool as the demo LP. The trader wallet signs each action.</p>
      </section>
      {plan && <section className="demo-live" aria-label="Swap status">
        <p>Trader <strong>{plan.account}</strong> · Pool <strong>{plan.pool}</strong></p>
        <p className="demo-address">{plan.wallet}</p>
        {settled ? <div className="demo-result" role="status">
          <h2>Swap settled on Hedera testnet</h2>
          <a href={`/demo?swap=${settled}`}>Review the verified swap and risk preview ↗</a>
        </div> : pending ? <p role="status">
          <a href={`https://hashscan.io/testnet/transaction/${pending.hash}`}>Trader transaction ↗</a>{' '}
          <button type="button" disabled={busy} onClick={async () => { setBusy(true); try { await check(pending); } finally { setBusy(false); } }}>Check receipt</button>
        </p> : plan.status === 'ready' ? <>
          <h2>{plan.action.label}</h2>
          {plan.quote && <p>Quoted <strong>{plan.quote} mmrUSD</strong> · Minimum <strong>{plan.minimum} mmrUSD</strong></p>}
          <button type="button" disabled={busy} onClick={perform}>{wallet ? 'Review in MetaMask' : 'Connect trader wallet'}</button>
        </> : <p>The trader has {plan.balance} mmrUSDC. The swap needs 0.5 mmrUSDC.</p>}
        {!pending && !settled && <p><button className="demo-secondary" type="button" disabled={busy} onClick={refresh}>Refresh quote</button></p>}
      </section>}
      {!plan && !error && <p role="status">Reading the trader balance and the demo pool…</p>}
      {error && <div className="demo-live" role="alert"><p>{error}</p><button type="button" onClick={refresh}>Check again</button></div>}
    </div>
  </main>;
}
