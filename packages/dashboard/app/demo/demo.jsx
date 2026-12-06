'use client';

import { useEffect, useState } from 'react';
import { Logo, PoweredByHedera, fonts } from '../brand';
import { pct, ProofLink, short, StateBadge, time } from '../decision-display';
import { FundedEvaluation } from '../desk/funded-evaluation';
import UniswapActionPreview from '../desk/uniswap-action-preview';

const hashPattern = /(?:^|\/)\b(0x[0-9a-f]{64})(?:$|[?#])/i;
const timestampTime = (value) => {
  if (value == null) return '—';
  const text = String(value);
  if (/^\d+(?:\.\d+)?$/.test(text)) return time(new Date(Number(text.split('.')[0]) * 1000).toISOString());
  return time(text);
};

async function loadProof(hash, signal) {
  const query = hash ? `?hash=${encodeURIComponent(hash)}` : '';
  const response = await fetch(`/api/desk/demo${query}`, { cache: 'no-store', signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Unable to verify the transaction.');
  return data;
}

function Trade({ trade }) {
  return <>
    <p><strong>{trade.input.amount} {trade.input.token}</strong> → <strong>{trade.output.amount} {trade.output.token}</strong></p>
    <p>Pool price after the swap <strong>{trade.price} mmrUSD per mmrUSDC</strong></p>
    <ProofLink href={trade.url}>Swap receipt</ProofLink>
  </>;
}

function UniswapPreview() {
  return <section id="uniswap" className="demo-live" aria-labelledby="uniswap-title">
    <span className="demo-label">Uniswap v4 · Robinhood Chain testnet</span>
    <h2 id="uniswap-title">Preview fee collection</h2>
    <p>See what fees the owner of USDG/TSLA position #1103185 could collect. This read-only preview needs no wallet.</p>
    <UniswapActionPreview />
    <div className="demo-links"><a href="/desk?view=position">View the position on the desk</a></div>
  </section>;
}

function HederaDecision({ decision }) {
  if (!decision) return null;
  const { position, reference, pool, qualification, vault, models, rejected = [], hcs = {} } = decision;
  const tone = decision.outcome === 'HOLD' ? 'hold' : 'hold';
  return <section id="hedera-decision" className="demo-live decision-panel" aria-labelledby="hedera-decision-title">
    <div className="decision-head">
      <div>
        <span className="demo-label">Recorded decision · Hedera testnet position #{position?.serial}</span>
        <h2 id="hedera-decision-title">Agent decision on the Hedera position</h2>
      </div>
      <StateBadge tone={tone}>{decision.outcome}</StateBadge>
    </div>
    <p className="decision-summary">{decision.reasonedOutcome}</p>
    <p className="decision-note">Decision <code title={decision.decisionId}>{short(decision.decisionId, 22)}</code> · {time(decision.capturedAt)} · market {decision.market?.id}. The owner keeps custody; this read-only record does not claim a settlement.</p>
    <div className="decision-grid">
      <article>
        <span>Read-only market benchmark</span>
        <b>{reference?.price} USDC/USD</b>
        <small>Pool {pool?.price} mmrUSD/mmrUSDC · {pool?.divergenceBps} bps divergence · limit {qualification?.policy?.maxDivergenceBps} bps</small>
        <small>Block {decision.block?.number} · {timestampTime(decision.block?.timestamp ?? decision.capturedAt)}</small>
      </article>
      <article>
        <span>Funded position</span>
        <b>#{position?.serial} · {position?.amounts?.[0]} + {position?.amounts?.[1]}</b>
        <small>mmrUSDC + mmrUSD · {position?.inRange ? 'in range' : 'out of range'} · liquidity {position?.liquidity}</small>
        <small>Vault {vault?.id} · owner {vault?.owner} · executor {vault?.executor}</small>
      </article>
      <article>
        <span>Rejected alternative</span>
        <b>{rejected[0]?.id ?? 'none'}</b>
        <small>Score versus the benchmark {rejected[0]?.score ?? '—'} · no execution was signed.</small>
        <small>{qualification?.executionReason ?? 'The vault is not execution-ready.'}</small>
      </article>
      <article>
        <span>Owner action</span>
        <b>None requested</b>
        <small>The vault is withdraw-only. A reduction needs a price reference for these exact tokens, an active heartbeat, and your approval of the exact terms.</small>
      </article>
    </div>
    <div className="decision-columns">
      <div>
        <h3>Hedera model vote <small>{pct(models?.agreement)} agreement</small></h3>
        <table className="decision-table">
          <thead><tr><th>Model</th><th>Choice</th><th>Confidence</th><th>Safe now</th></tr></thead>
          <tbody>{(models?.votes ?? []).map((vote) => <tr key={vote.id}>
            <td><b>{vote.label}</b><small>{vote.model}</small></td><td><b>{vote.choice}</b></td>
            <td>{pct(vote.confidence)}</td><td>{pct(vote.executeProbability)}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <div>
        <h3>Why the action stopped</h3>
        <p className="decision-note">{decision.risk?.reason}</p>
        <p className="decision-note">The price check used Kraken USDC/USD to compare the mock tokens. This benchmark supports a read-only decision.</p>
      </div>
    </div>
    <div className="decision-evidence">
      <h3>Public evidence</h3>
      <div className="demo-links" aria-label="Hedera decision evidence">
        {hcs.proposal && <ProofLink href={hcs.proposal}>Hedera proposal (HCS)</ProofLink>}
        {hcs.verdict && <ProofLink href={hcs.verdict}>Hedera risk verdict (HCS)</ProofLink>}
        {position?.transaction && <ProofLink href={`https://hashscan.io/testnet/transaction/${position.transaction}`}>Position #{position.serial} mint</ProofLink>}
        {decision.traderSwap?.url && <ProofLink href={decision.traderSwap.url}>0.5 mmrUSDC trader swap</ProofLink>}
        <ProofLink href={`https://hashscan.io/testnet/contract/${vault?.id ?? '0.0.11721194'}`}>Hedera demo vault</ProofLink>
      </div>
    </div>
  </section>;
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
      <h2>Swap moves the pool price</h2>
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

export default function Demo({ initialSwap = '', hederaDecision }) {
  const [ready, setReady] = useState(false);
  const [proof, setProof] = useState(null);
  const [proofError, setProofError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [input, setInput] = useState(initialSwap);
  const [observation, setObservation] = useState(null);
  const [observationError, setObservationError] = useState('');
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setReady(true);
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
        <a id="live-decision" href="/desk?view=live-decision">Live decision</a>
        <a href="#uniswap">Uniswap fees</a>
        <a href="#hedera-decision">Hedera decision</a>
        <a href="#receipts">Receipts</a>
        <a href="https://github.com/r0bops/MakerMind/blob/develop/docs/JUDGE_GUIDE.md" target="_blank" rel="noreferrer">Judge evidence guide ↗</a>
        <a href="/desk?view=funded">Funded positions</a>
        <a href="/desk?mode=depeg">Depeg replay</a>
        <a href="/desk?mode=hims">HIMS replay</a>
      </nav>
      <section className="demo-intro" aria-labelledby="demo-title">
        <span className="demo-label">Recorded settlement · Hedera testnet</span>
        <h1 id="demo-title">Stress-test a liquidity position</h1>
        <p>Choose a price shock, see how a swap would change the funded SaucerSwap position, and run the LP desk against that scenario.</p>
        <div className="demo-links"><a href="/desk?view=scenarios">Explore market scenarios</a></div>
      </section>

      <UniswapPreview />
      <FundedEvaluation />
      <HederaDecision decision={hederaDecision} />

      <section id="receipts" className="decision-receipts" aria-labelledby="receipts-title">
        <div className="decision-head">
          <div>
            <span className="demo-label">Recorded scenario · Hedera testnet</span>
            <h2 id="receipts-title">Receipts from the settled run</h2>
          </div>
          <StateBadge tone="hold">HISTORICAL</StateBadge>
        </div>
        <p className="decision-note">These receipts are real testnet transactions from the depeg rehearsal. They use the team-seeded mock pair.</p>
        {proof ? <Walkthrough proof={proof} />
          : proofError ? <div className="demo-live" role="alert"><p>{proofError}</p>
            <button type="button" onClick={() => { setProofError(''); setRefresh(refresh + 1); }}>Retry verification</button></div>
            : <p role="status">Verifying Hedera receipts and agent messages…</p>}
      </section>

      <details className="demo-live" open={initialSwap ? true : undefined}>
        <summary>Verify another testnet swap</summary>
        <form onSubmit={checkSwap}>
          <label htmlFor="demo-swap">Hedera transaction hash</label>
          <div className="demo-form">
            <input disabled={!ready} id="demo-swap" placeholder="Transaction hash or HashScan link" value={input} onChange={(event) => setInput(event.target.value)} />
            <button type="submit" disabled={!ready || checking}>{checking ? 'Checking…' : 'Verify swap'}</button>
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
        <a href="/demo/funding">Fund the Hedera demo vault</a>
      </nav>
    </div>
  </main>;
}
