'use client';

import { useEffect, useState } from 'react';
import { Logo, PoweredByHedera, fonts } from '../brand';

const hashPattern = /(?:^|\/)\b(0x[0-9a-f]{64})(?:$|[?#])/i;
const short = (value, length = 10) => typeof value === 'string' && value.length > length ? `${value.slice(0, length)}…` : value ?? '—';
const time = (value) => {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? `${new Date(parsed).toISOString().slice(0, 19).replace('T', ' ')} UTC` : '—';
};
const pct = (value) => typeof value === 'number' ? `${(value * 100).toFixed(0)}%` : '—';
const fixed = (value, places = 6) => {
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(places) : value ?? '—';
};
const observedText = (value) => {
  if (value == null) return '—';
  if (typeof value !== 'object') return String(value);
  return Object.entries(value).map(([key, item]) => `${key} ${item}`).join(' · ');
};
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

async function loadDecision(signal) {
  const response = await fetch('/api/desk/demo/decision?size=0.001', { cache: 'no-store', signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Unable to read the live decision.');
  return data;
}

function ProofLink({ href, children }) {
  return <a href={href} target="_blank" rel="noreferrer">{children}<span aria-hidden="true"> ↗</span></a>;
}

function Trade({ trade }) {
  return <>
    <p><strong>{trade.input.amount} {trade.input.token}</strong> → <strong>{trade.output.amount} {trade.output.token}</strong></p>
    <p>Pool price after the swap <strong>{trade.price} mmrUSD per mmrUSDC</strong></p>
    <ProofLink href={trade.url}>Swap receipt</ProofLink>
  </>;
}

function StateBadge({ tone = '', children }) {
  return <span className={`decision-badge ${tone}`}>{children}</span>;
}

function UniswapPreview() {
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);

  async function check() {
    setChecking(true);
    setError('');
    setResult(null);
    try {
      const response = await fetch('/api/desk/demo/uniswap', { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setResult(data);
    } catch {
      setError('Unable to verify collection on Robinhood testnet. Try again in a moment.');
    } finally {
      setChecking(false);
    }
  }

  return <section id="uniswap" className="demo-live" aria-labelledby="uniswap-title">
    <span className="demo-label">Uniswap v4 · Robinhood Chain testnet</span>
    <h2 id="uniswap-title">Preview fee collection</h2>
    <p>See what fees the owner of USDG/TSLA position #1103185 could collect. This read-only preview needs no wallet.</p>
    <button type="button" disabled={checking} onClick={check}>{checking ? 'Checking the position…' : 'Check collectible fees'}</button>
    <div role="status" aria-live="polite">{result && <div className="demo-result">
      <b>{result.fees ? `${result.fees.usdg} USDG and ${result.fees.tsla} TSLA collectible` : 'Fee amounts unavailable'}</b>
      <p>The owner’s collection call passed simulation at {time(result.at)}. No funds moved.</p>
      <ProofLink href={`https://explorer.testnet.chain.robinhood.com/block/${result.block}`}>Block {result.block}</ProofLink>
    </div>}</div>
    {error && <p role="alert">{error}</p>}
  </section>;
}

function LiveDecision({ live, error, loading }) {
  if (loading) return <section id="live-decision" className="demo-live decision-panel" aria-label="Live decision">
    <p role="status">Reading the independent TSLA reference, the executable Uniswap quote, and the three decision models…</p>
  </section>;
  if (error) return <section id="live-decision" className="demo-live decision-panel" aria-label="Live decision">
    <div role="alert"><p>{error}</p><p className="decision-note">The recorded receipts below remain available without a live source.</p></div>
  </section>;
  if (!live?.decision) return null;
  const { decision, cases = [], hedera, evidence = {}, rwa, tradingApi } = live;
  const reference = decision.inputs?.reference;
  const quote = decision.inputs?.quote;
  const votes = decision.models?.votes ?? [];
  const failures = decision.models?.failures ?? [];
  const risk = decision.risk ?? {};
  const officer = decision.riskOfficer ?? risk.officer ?? live.riskReview ?? null;
  const tone = decision.outcome === 'HOLD' || decision.outcome === 'ESCALATE' ? 'hold' : 'execute';
  return <section id="live-decision" className="demo-live decision-panel" aria-labelledby="live-decision-title">
    <div className="decision-head">
      <div>
        <span className="demo-label">Live market check · Robinhood Chain testnet + Hedera testnet</span>
        <h2 id="live-decision-title">Price → decision → receipts</h2>
      </div>
      <StateBadge tone={tone}>{decision.outcome}</StateBadge>
    </div>
    <p className="decision-summary">{decision.reasonedOutcome}</p>
    <p className="decision-note">
      Decision <code title={decision.decisionId}>{short(decision.decisionId, 22)}</code> · {time(decision.createdAt)} · expires {time(decision.expiresAt)}.
      The reference is a <strong>{reference?.mapping ?? 'benchmark'}</strong> for the test token; the executable quote is separate.
    </p>

    <div className="decision-grid">
      <article>
        <span>Independent reference</span>
        <b>{reference?.quote?.mid ?? '—'} USDG / TSLA</b>
        <small>Bid {reference?.quote?.bid ?? '—'} · ask {reference?.quote?.ask ?? '—'} · Kraken USDG/USD {fixed(reference?.conversion?.mid)}</small>
        <small>Provider {time(reference?.provider?.generatedAt)} · observed {time(reference?.marketObservationAt)}</small>
        <StateBadge tone={reference?.status === 'live' ? 'ok' : 'hold'}>{reference?.session?.label ?? reference?.status ?? 'unavailable'}</StateBadge>
      </article>
      <article>
        <span>Executable Uniswap quote</span>
        <b>{quote?.size?.input ?? '—'} → {quote?.output?.formatted ?? '—'} USDG</b>
        <small>Minimum {quote?.minimumOut?.formatted ?? '—'} · fee {quote?.feeTier ?? '—'} · block {quote?.block?.number ?? '—'}</small>
        <small>Quoted {time(quote?.block?.timestamp)} · reference age {reference?.ageSeconds ?? '—'}s</small>
        <small>Quoter {short(quote?.quoter, 12)}</small>
      </article>
      {tradingApi && tradingApi.status !== 'not-configured' && <article className="wide" data-testid="trading-api-quote">
        <span>Uniswap Trading API quote · Robinhood Chain mainnet</span>
        <b>{tradingApi?.status === 'live' ? `${tradingApi.size?.input} → ${tradingApi.output?.formatted} ${tradingApi.output?.token}` : '—'}</b>
        <small>Price {tradingApi?.price ?? '—'} {tradingApi?.priceUnit ?? 'USDG / TSLA'} · gap to reference {tradingApi?.gapBps ?? '—'} bps</small>
        <small>Routing {tradingApi?.routing ?? '—'} · gas {tradingApi?.gasFeeUsd ? `$${tradingApi.gasFeeUsd}` : '—'} · fetched {time(tradingApi?.fetchedAt)}</small>
        <StateBadge tone={tradingApi?.status === 'live' ? 'ok' : 'hold'}>{tradingApi?.status === 'live' ? 'LIVE QUOTE' : 'UNAVAILABLE'}</StateBadge>
      </article>}
      <article>
        <span>Price gap vs policy</span>
        <b>{decision.gate?.divergenceBps ?? '—'} bps</b>
        <small>Limit {decision.gate?.policy?.maxDivergenceBps ?? 100} bps · {decision.gate?.reason ?? 'valid'}</small>
        <small>Quote price {quote?.price ?? '—'} USDG / TSLA</small>
        <StateBadge tone={decision.gate?.allowed ? 'ok' : 'hold'}>{decision.gate?.allowed ? 'POLICY PASS' : 'NO ACTION'}</StateBadge>
      </article>
      <article>
        <span>Execution review</span>
        <b>{decision.outcome === 'HOLD' ? 'No transaction' : risk.verdict ?? 'ESCALATE'}</b>
        <small>{risk.reason ?? 'Independent risk review is unavailable.'}</small>
        {officer && <small data-testid="risk-officer">Risk Officer {officer.model?.model ?? 'model'}: <b>{officer.status}</b> · {officer.reason}</small>}
        <small>Owner approval remains required for any execution. The executor is restricted.</small>
      </article>
    </div>

    <div className="decision-columns">
      <div>
        <h3>Decision models <small>{pct(decision.models?.agreement)} agreement</small></h3>
        <table className="decision-table">
          <thead><tr><th>Model</th><th>Choice</th><th>Confidence</th><th>Safe now</th><th>Latency</th></tr></thead>
          <tbody>{votes.map((vote) => <tr key={vote.id}>
            <td><b>{vote.label}</b><small>{vote.model}</small></td>
            <td><b>{vote.choice}</b></td>
            <td>{pct(vote.confidence)}</td>
            <td>{pct(vote.executeProbability)}</td>
            <td>{vote.latencyMs} ms</td>
          </tr>)}</tbody>
        </table>
        {failures.map((failure) => <p key={failure.id} role="alert">{failure.label}: {failure.error}</p>)}
        <p className="decision-note">Jev selects from the Quant menu. Luna and Gemini answer the same typed questions independently. A failure or split escalates; it never executes.</p>
      </div>
      <div>
        <h3>Independent risk check</h3>
        <table className="decision-table">
          <thead><tr><th>Check</th><th>Result</th><th>Observed</th></tr></thead>
          <tbody>{(risk.checks ?? []).map((check) => <tr key={check.id}>
            <td>{check.id.replaceAll('-', ' ')}</td><td><b className={check.pass ? 'pass' : 'fail'}>{check.pass ? 'PASS' : 'FAIL'}</b></td>
            <td>{observedText(check.observed)}</td>
          </tr>)}</tbody>
        </table>
        {officer && <div data-testid="risk-officer-review">
          <h4>AI Risk Officer <small>{officer.model?.model ?? 'Gemini Decision'}</small></h4>
          <p><b className={officer.status === 'APPROVE' ? 'pass' : 'fail'}>{officer.status}</b> · {officer.reason}</p>
          {officer.model && <table className="decision-table">
            <thead><tr><th>Question</th><th>Answer</th></tr></thead>
            <tbody>
              <tr><td>Exact evidence match</td><td>{pct(officer.model.evidenceMatch)}</td></tr>
              <tr><td>Safe to execute</td><td>{pct(officer.model.executionSafe)}</td></tr>
              <tr><td>Policy breach</td><td>{pct(officer.model.policyBreach)}</td></tr>
              <tr><td>Recorded state digest</td><td><code>{short(officer.stateDigest, 18)}</code></td></tr>
            </tbody>
          </table>}
          <p className="decision-note">The reviewer sees the exact proposal, Quant menu, custody, reference timestamps and policy limits. It cannot change the decision ID, calldata, fingerprint or expiry. Its verdict is advisory to the deterministic gate; the executor requires a current APPROVE and still rechecks the owner approval.</p>
        </div>}
        <p className="decision-note">The Risk Officer is independent of the selector. A deterministic veto cannot be overridden by a model vote.</p>
      </div>
    </div>

    <details className="decision-details">
      <summary>Quant-scored candidates and the rejected alternatives</summary>
      <table className="decision-table">
        <thead><tr><th>Candidate</th><th>Eligible</th><th>Score vs hold</th><th>Reason</th></tr></thead>
        <tbody>{(decision.candidates ?? []).map((candidate) => <tr key={candidate.id} className={candidate.id === decision.selected?.id ? 'selected' : ''}>
          <td><b>{candidate.id}</b><small>{candidate.description}</small></td>
          <td>{candidate.eligible ? 'yes' : 'no'}</td>
          <td>{candidate.score ?? '—'}</td>
          <td>{candidate.reason ?? 'supported'}</td>
        </tr>)}</tbody>
      </table>
    </details>

    <details className="decision-details">
      <summary>Policy controls: fresh, closed, stale and divergent inputs</summary>
      <table className="decision-table">
        <thead><tr><th>Case</th><th>Allowed</th><th>Reason</th><th>Source</th></tr></thead>
        <tbody>{cases.map((item) => <tr key={item.id}>
          <td><b>{item.label ?? item.id}</b></td>
          <td>{item.allowed ? 'yes' : 'no'}</td>
          <td>{item.reason ?? 'valid'}</td>
          <td>{item.synthetic ? 'synthetic control' : 'live provider'}</td>
        </tr>)}</tbody>
      </table>
    </details>

    <div className="decision-evidence">
      <h3>Public evidence</h3>
      <div className="demo-links" aria-label="Live decision evidence">
        {evidence.hederaPosition && <ProofLink href={evidence.hederaPosition}>Hedera position #530 mint</ProofLink>}
        <ProofLink href={evidence.hederaVault ?? 'https://hashscan.io/testnet/contract/0.0.11721194'}>Hedera demo vault</ProofLink>
        {evidence.hederaHcsProposal && <ProofLink href={evidence.hederaHcsProposal}>Published HOLD proposal (seq 12)</ProofLink>}
        {evidence.hederaHcsVerdict && <ProofLink href={evidence.hederaHcsVerdict}>Published HOLD risk verdict (seq 13)</ProofLink>}
        {evidence.hederaTopic && <ProofLink href={evidence.hederaTopic}>Hedera audit topic</ProofLink>}
        <ProofLink href={evidence.robinhoodMint}>Robinhood NFT 1103185 mint</ProofLink>
        <ProofLink href={evidence.robinhoodNft}>Robinhood NFT custody</ProofLink>
        <ProofLink href={evidence.benchmark}>Model benchmark evidence</ProofLink>
        {evidence.riskOfficerVeto && <ProofLink href={evidence.riskOfficerVeto}>Risk Officer veto replay</ProofLink>}
      </div>
      <p className="decision-note">
        Hedera read: {hedera?.status ?? 'unavailable'} · {hedera?.positions?.length ?? 0} position(s)
        {hedera?.positions?.map((position) => ` · #${position.serial} ${position.inRange ? 'in range' : 'out of range'}`)}
        {rwa?.summary ? ` · ${rwa.summary}` : ''}
      </p>
    </div>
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

export default function Demo({ initialSwap = '' }) {
  const [proof, setProof] = useState(null);
  const [proofError, setProofError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [input, setInput] = useState(initialSwap);
  const [observation, setObservation] = useState(null);
  const [observationError, setObservationError] = useState('');
  const [checking, setChecking] = useState(false);
  const [live, setLive] = useState(null);
  const [liveError, setLiveError] = useState('');
  const [liveLoading, setLiveLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    loadProof(null, controller.signal).then(setProof).catch((error) => {
      if (!controller.signal.aborted) setProofError(error.message);
    });
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    const controller = new AbortController();
    loadDecision(controller.signal).then(setLive).catch((error) => {
      if (!controller.signal.aborted) setLiveError(error.message);
    }).finally(() => { if (!controller.signal.aborted) setLiveLoading(false); });
    return () => controller.abort();
  }, []);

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
        <a href="#live-decision">Live decision</a>
        <a href="#uniswap">Uniswap fees</a>
        <a href="#hedera-decision">Hedera decision</a>
        <a href="#receipts">Receipts</a>
        <a href="/desk?view=funded">Funded positions</a>
        <a href="/desk?mode=depeg">Depeg replay</a>
        <a href="/desk?mode=hims">HIMS replay</a>
        <a href="/onboard">Setup</a>
      </nav>
      <section className="demo-intro" aria-labelledby="demo-title">
        <span className="demo-label">Live check + recorded settlement · Hedera testnet</span>
        <h1 id="demo-title">Stress-test a liquidity position</h1>
        <p>Choose a price shock, see how a swap would change the funded SaucerSwap position, and run the LP desk against that scenario.</p>
        <div className="demo-links"><a href="/desk?view=scenarios">Explore market scenarios</a></div>
      </section>

      <UniswapPreview />
      <LiveDecision live={live} error={liveError} loading={liveLoading} />
      <HederaDecision decision={live?.hederaDecision} />

      <section id="receipts" className="decision-receipts" aria-labelledby="receipts-title">
        <div className="decision-head">
          <div>
            <span className="demo-label">Recorded scenario · Hedera testnet</span>
            <h2 id="receipts-title">Receipts from the settled run</h2>
          </div>
          <StateBadge tone="hold">HISTORICAL</StateBadge>
        </div>
        <p className="decision-note">These receipts are real testnet transactions from the depeg rehearsal. They are separate from the live decision above and use the team-seeded mock pair.</p>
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
        <a href="/demo/funding">Fund the Hedera demo vault</a>
      </nav>
    </div>
  </main>;
}
