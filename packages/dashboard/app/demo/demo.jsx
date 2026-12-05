'use client';

import { useEffect, useState } from 'react';
import { Logo, PoweredByHedera, fonts } from '../brand';

const hashPattern = /(?:^|\/)\b(0x[0-9a-f]{64})(?:$|[?#])/i;

async function loadProof(hash, signal) {
  const query = hash ? `?hash=${encodeURIComponent(hash)}` : '';
  const response = await fetch(`/api/desk/demo${query}`, { cache: 'no-store', signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Unable to verify the transaction.');
  return data;
}

function ProofLink({ href, children }) {
  return <a href={href} target="_blank" rel="noreferrer">{children} ↗</a>;
}

function Trade({ trade }) {
  return <>
    <p><strong>{trade.input.amount} {trade.input.token}</strong> → <strong>{trade.output.amount} {trade.output.token}</strong></p>
    <p>Pool price after the swap <strong>{trade.price} mmrUSD per mmrUSDC</strong></p>
    <ProofLink href={trade.url}>Swap receipt</ProofLink>
  </>;
}

function VaultContext({ snapshot }) {
  if (!snapshot) return null;
  const { status, asOf, vault, positions } = snapshot;
  const messages = {
    empty: 'The vault has no active position in this pool.',
    indexing: 'Hedera is still indexing the vault’s positions.',
    unavailable: 'The position read is temporarily unavailable.',
    cached: 'Showing the last verified position read.',
  };
  return <div className="demo-result">
    <b>Hedera demo vault</b>
    {messages[status] && <p>{messages[status]}</p>}
    {asOf && <p>Position read at Hedera block <strong>{asOf.block}</strong> on <time dateTime={asOf.at}>{asOf.at.slice(0, 16).replace('T', ' ')} UTC</time>.</p>}
    {positions.map(({ serial, inRange, amounts }) => <p key={serial}>
      Position #{serial} is {inRange ? 'in range' : 'out of range'} with <strong>{amounts[0]} mmrUSDC and {amounts[1]} mmrUSD</strong>.
    </p>)}
    <div className="demo-links">
      {status === 'empty' && <a href="/demo/funding">Fund this vault</a>}
      <ProofLink href={`https://hashscan.io/testnet/contract/${vault}`}>Vault on HashScan</ProofLink>
    </div>
  </div>;
}

function Walkthrough({ proof }) {
  const { trade, proposal, risk, approval, settlement } = proof;
  return <ol className="demo-steps">
    <li>
      <h2>Trader moves the price</h2>
      <Trade trade={trade} />
    </li>
    <li>
      <h2>Analyst proposes a {proposal.reduced}% reduction</h2>
      <p>The first depeg warning fired while position #{proposal.serial} was still in range.</p>
      <ProofLink href={proposal.url}>Analyst’s HCS message</ProofLink>
    </li>
    <li>
      <h2>Risk Officer and owner approve</h2>
      <p>The Risk Officer approved the proposal. The owner signed the exact liquidity, minimum outputs, and deadline.</p>
      <div className="demo-links"><ProofLink href={risk.url}>Risk verdict</ProofLink><ProofLink href={approval.url}>Owner approval</ProofLink></div>
    </li>
    <li>
      <h2>Restricted executor settles</h2>
      <p><strong>{settlement.collected.map(({ amount, token }) => `${amount} ${token}`).join(' and ')}</strong> returned to the vault.</p>
      <ProofLink href={settlement.url}>Reduction receipt</ProofLink>
    </li>
  </ol>;
}

export default function Demo({ initialSwap = '' }) {
  const [proof, setProof] = useState(null);
  const [proofError, setProofError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [input, setInput] = useState(initialSwap);
  const [observation, setObservation] = useState(null);
  const [observationError, setObservationError] = useState('');
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    loadProof(null, controller.signal).then(setProof).catch((error) => {
      if (!controller.signal.aborted) setProofError(error.message);
    });
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    if (!initialSwap) return;
    const controller = new AbortController();
    setChecking(true);
    loadProof(initialSwap, controller.signal)
      .then(setObservation)
      .catch((error) => { if (!controller.signal.aborted) setObservationError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setChecking(false); });
    return () => controller.abort();
  }, [initialSwap]);

  async function checkSwap(event) {
    event.preventDefault();
    setObservation(null);
    const hash = input.trim().match(hashPattern)?.[1];
    if (!hash) { setObservationError('Enter a Hedera transaction hash or paste its explorer link.'); return; }
    setChecking(true);
    setObservationError('');
    try { setObservation(await loadProof(hash)); }
    catch (error) { setObservationError(error.message); }
    finally { setChecking(false); }
  }

  return <main className={`onboard demo-page ${fonts}`}>
    <header><Logo size={22} /><PoweredByHedera /></header>
    <div className="demo-frame">
      <nav className="demo-links" aria-label="Demo views">
        <a href="/desk?source=verified&view=funded">Funded positions</a>
        <a href="/desk?mode=depeg">Depeg backtest</a>
        <a href="/onboard">Setup</a>
      </nav>
      <section className="demo-intro" aria-labelledby="demo-title">
        <span className="demo-label">Recorded scenario · Hedera testnet</span>
        <h1 id="demo-title">From swap to settlement</h1>
        <p>A historical depeg drove the testnet rehearsal. Follow the trader’s swap and the LP reduction through their public receipts.</p>
      </section>
      {proof ? <Walkthrough proof={proof} />
        : proofError ? <div className="demo-live" role="alert"><p>{proofError}</p>
          <button type="button" onClick={() => { setProofError(''); setRefresh(refresh + 1); }}>Retry verification</button></div>
          : <p role="status">Verifying Hedera receipts and agent messages…</p>}

      <details className="demo-live" open={initialSwap ? true : undefined}>
        <summary>Verify another testnet swap</summary>
        <form onSubmit={checkSwap}>
          <label htmlFor="demo-swap">Hedera transaction hash</label>
          <div className="demo-form">
            <input id="demo-swap" placeholder="Transaction hash or HashScan link" value={input} onChange={(event) => setInput(event.target.value)} />
            <button type="submit" disabled={checking}>{checking ? 'Checking…' : 'Verify swap'}</button>
          </div>
        </form>
        {observationError && <p role="alert">{observationError}</p>}
        {observation && <div className="demo-result" role="status">
          <b>{observation.mode === 'recorded' ? 'Recorded scenario swap verified' : 'Testnet swap verified'}</b>
          <Trade trade={observation.trade} />
          <p><strong>{observation.verdict} · Preview</strong> {observation.reason}</p>
          <VaultContext snapshot={observation.currentVault} />
        </div>}
      </details>
      <nav className="demo-links" aria-label="Testnet operations">
        <a href="/demo/funding">Fund the Hedera demo vault</a><a href="/demo/trader">Make a testnet swap</a>
      </nav>
    </div>
  </main>;
}
