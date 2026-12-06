'use client';

import { useEffect, useState } from 'react';
import { Logo, PoweredByHedera, fonts } from '../brand';
import { pct, ProofLink, Reason, short, StateBadge, Term, time } from '../decision-display';
import { FundedEvaluation } from '../desk/funded-evaluation';
import UniswapActionPreview from '../desk/uniswap-action-preview';

const hashPattern = /(?:^|\/)\b(0x[0-9a-f]{64})(?:$|[?#])/i;
const timestampTime = (value) => {
  if (value == null) return '—';
  const text = String(value);
  if (/^\d+(?:\.\d+)?$/.test(text)) return time(new Date(Number(text.split('.')[0]) * 1000).toISOString());
  return time(text);
};

const day = (value) => {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '';
};
const amount = (value) => Number(value).toLocaleString('en-US', { maximumFractionDigits: 2 });
// Quant scores are in millionths of mmrUSD.
const micro = (value) => Number.isFinite(Number(value)) && value != null ? `${(Number(value) / 1e6).toFixed(4)} mmrUSD` : '—';
const REJECTED = { REDUCE_25: 'Reduce by 25%', REDUCE_50: 'Reduce by 50%', REDUCE_HEDERA_25: 'Reduce by 25%' };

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
    <ProofLink href={trade.url} proves="A real swap on SaucerSwap moved the pool price. The amounts and the resulting price on this page are read from this transaction.">Swap receipt</ProofLink>
    {trade.block && <small>Hedera block {trade.block} · {time(trade.at)}</small>}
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

function HederaDecision({ decision, settledSerial }) {
  if (!decision) return null;
  const { position, reference, pool, qualification, vault, models, rejected = [], hcs = {} } = decision;
  const tone = decision.outcome === 'HOLD' ? 'hold' : 'hold';
  return <section id="hedera-decision" className="demo-live decision-panel" aria-labelledby="hedera-decision-title">
    <div className="decision-head">
      <div>
        <span className="demo-label">Recorded decision · Hedera testnet position #{position?.serial}</span>
        <h2 id="hedera-decision-title">Agent decision on the Hedera position</h2>
      </div>
      <Term k={decision.outcome === 'ESCALATE' ? 'escalate' : 'hold'} side="left"><StateBadge tone={tone}>{decision.outcome}</StateBadge></Term>
    </div>
    <p className="decision-summary">{decision.outcome === 'ESCALATE' ? 'The agents declined to act and handed this one to the owner. No funds moved.' : decision.reasonedOutcome}</p>
    <p className="decision-note"><span className="time-chip recorded">Recorded {day(decision.capturedAt)} · position #{position?.serial}</span> A later position than the settled run{settledSerial ? ` (#${settledSerial})` : ''} above. Decision <code title={decision.decisionId}>{short(decision.decisionId, 22)}</code> · {time(decision.capturedAt)}. The owner keeps custody; this read-only record does not claim a settlement.</p>
    <div className="decision-grid">
      <article>
        <span>Read-only market <Term k="benchmark">benchmark</Term></span>
        <b>{reference?.price} USDC/USD</b>
        <small>Pool {pool?.price} mmrUSD/mmrUSDC · {pool?.divergenceBps} <Term k="bps">bps</Term> <Term k="divergence">divergence</Term> · limit {qualification?.policy?.maxDivergenceBps} bps</small>
        <small>Block {decision.block?.number} · {timestampTime(decision.block?.timestamp ?? decision.capturedAt)}</small>
      </article>
      <article>
        <span>Funded position</span>
        <b>#{position?.serial} · {position?.amounts?.[0]} + {position?.amounts?.[1]}</b>
        <small>mmrUSDC + mmrUSD · <Term k="inRange">{position?.inRange ? 'in range' : 'out of range'}</Term> · <Term k="liquidity">liquidity</Term> {Number(position?.liquidity).toLocaleString('en-US')}</small>
        <small>Vault {vault?.id} · owner <span title={vault?.owner}>{short(vault?.owner, 8)}</span> · <Term k="executor">executor</Term> <span title={vault?.executor}>{short(vault?.executor, 8)}</span></small>
      </article>
      <article>
        <span>Rejected alternative</span>
        <b>{REJECTED[rejected[0]?.id] ?? rejected[0]?.id ?? 'none'}</b>
        <small><Term k="quant">Quant</Term> score versus holding {micro(rejected[0]?.score)} · no execution was signed.</small>
        <small><Reason code={qualification?.executionReason} fallback="The vault is not execution-ready." /></small>
      </article>
      <article>
        <span>Owner action</span>
        <b>None requested</b>
        <small>The vault is <Term k="withdrawOnly">withdraw-only</Term>. A reduction needs a price reference for these exact tokens, an active <Term k="heartbeat">heartbeat</Term>, and your approval of the exact terms.</small>
      </article>
    </div>
    <div className="decision-columns">
      <div>
        <h3>Model vote <small>{pct(models?.agreement)} agreement</small></h3>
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
        {hcs.proposal && <ProofLink href={hcs.proposal} proves="The Analyst published this proposal to the public Hedera message log before any verdict, from its own account.">Hedera proposal (HCS)</ProofLink>}
        {hcs.verdict && <ProofLink href={hcs.verdict} proves="A separate Risk Officer account answered the same proposal on the public log. Its verdict was to stop, and no transaction followed.">Hedera risk verdict (HCS)</ProofLink>}
        {position?.transaction && <ProofLink href={`https://hashscan.io/testnet/transaction/${position.transaction}`} proves={`Position #${position.serial} is real: this transaction minted it into the owner's vault with real testnet tokens.`}>Position #{position.serial} mint</ProofLink>}
        {decision.traderSwap?.url && <ProofLink href={decision.traderSwap.url} proves="An outside trader account made this swap. It is the market move the agents were reacting to.">0.5 mmrUSDC trader swap</ProofLink>}
        <ProofLink href={`https://hashscan.io/testnet/contract/${vault?.id ?? '0.0.11721194'}`} proves="The vault contract that holds the position. Its code limits the executor to the owner's approved terms.">Hedera demo vault</ProofLink>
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

// The walkthrough video sits beside the records it narrates, with the same section names.
function DemoVideo({ url }) {
  const youtube = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/))([\w-]{6,})/)?.[1];
  const loom = url.match(/loom\.com\/(?:share|embed)\/([\w-]+)/)?.[1];
  const vimeo = url.match(/vimeo\.com\/(?:video\/)?(\d+)/)?.[1];
  const embed = youtube ? `https://www.youtube-nocookie.com/embed/${youtube}` : loom ? `https://www.loom.com/embed/${loom}` : vimeo ? `https://player.vimeo.com/video/${vimeo}` : null;
  const file = /\.(mp4|webm|mov)(\?|$)/i.test(url);
  return <section id="video" className="demo-video" aria-labelledby="video-title">
    <span className="demo-label" id="video-title">Walkthrough video</span>
    {embed ? <div className="frame"><iframe src={embed} title="MakerMind walkthrough video" loading="lazy" allow="fullscreen; picture-in-picture" allowFullScreen /></div>
      : file ? <div className="frame"><video src={url} controls preload="metadata" /></div>
        : <div className="demo-links"><a href={url} target="_blank" rel="noreferrer">Watch the demo video ↗</a></div>}
    <div className="demo-links" aria-label="Sections shown in the video">
      <a href="#receipts">Settled run and receipts</a><a href="#hedera-decision">The refusal</a><a href="/desk?view=live-decision">Agents deciding now</a><a href="/desk?mode=depeg">2023 crash replay</a>
    </div>
  </section>;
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
      <p>The first depeg warning fired while position #{proposal.serial} was still <Term k="inRange">in range</Term>.</p>
      <ProofLink href={proposal.url} proves={`The Analyst agent proposed removing ${proposal.reduced}% of position #${proposal.serial}, on the public Hedera message log, before anything moved.`}>Analyst’s <Term k="hcs">HCS</Term> message</ProofLink>
    </li>
    <li>
      <h2>Risk Officer and owner approve</h2>
      <p>The Risk Officer approved the proposal. The owner signed the exact liquidity, minimum outputs, and deadline.</p>
      <div className="demo-links"><ProofLink href={risk.url} proves="A second agent, on its own account, reviewed the same proposal and approved it on the public log.">Risk verdict</ProofLink><ProofLink href={approval.url} proves={`The owner (${approval.owner}) signed these exact terms on-chain. The agents could not change the size, the minimum proceeds or the deadline afterwards.`}>Owner approval</ProofLink></div>
      <small>Owner {approval.owner} · verdict {risk.verdict}</small>
    </li>
    <li>
      <h2><Term k="executor">Restricted executor</Term> settles</h2>
      <p><strong>{settlement.collected.map(({ amount, token }) => `${amount} ${token}`).join(' and ')}</strong> returned to the vault.</p>
      <ProofLink href={settlement.url} proves={`The executor removed the approved share of liquidity and the tokens landed in the owner's vault (${settlement.vault}), not with the agent.`}>Reduction receipt</ProofLink>
      <small>Executor {settlement.executor} → vault {settlement.vault} · Hedera block {settlement.block}</small>
    </li>
  </ol>;
}

export default function Demo({ initialSwap = '', hederaDecision, videoUrl = '' }) {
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
        <a href="#receipts">Receipts</a>
        <a href="#hedera-decision">Hedera decision</a>
        <a href="#uniswap">Uniswap fees</a>
        <a href="https://github.com/r0bops/MakerMind/blob/develop/docs/JUDGE_GUIDE.md" target="_blank" rel="noreferrer">Judge evidence guide ↗</a>
        <a href="/desk?view=funded">Funded positions</a>
        <a href="/desk?mode=depeg">Depeg replay</a>
        <a href="/desk?mode=hims">HIMS replay</a>
      </nav>
      <section className="demo-intro" aria-labelledby="demo-title">
        <span className="demo-label">Recorded settlement · Hedera testnet{proof ? ` · ${day(proof.trade.at)}` : ''}</span>
        <h1 id="demo-title">Agents cut a liquidity position and settled it on Hedera</h1>
        <p>A swap pushed the pool price. Three agents proposed, checked and settled a smaller position, inside limits the owner signed. Every step below is a public Hedera record.</p>
        {proof && <ul className="demo-result-strip" aria-label="Settled result">
          <li><span>Position reduced</span><b>{proof.proposal.reduced}%</b><small>of position #{proof.proposal.serial}, after the price moved to {Number(proof.trade.price).toFixed(4)}</small></li>
          <li><span>Returned to the owner’s vault</span><b>{proof.settlement.collected.map(({ amount: value }) => amount(value)).join(' + ')}</b><small>{proof.settlement.collected.map(({ token }) => token).join(' + ')} · the agent never held the funds</small></li>
          <li><span>Settled on Hedera</span><b>4 public records</b><small><a href="#receipts">Proposal, risk verdict, owner approval and receipt ↓</a></small></li>
        </ul>}
      </section>
      {videoUrl && <DemoVideo url={videoUrl} />}
      <section id="receipts" className="decision-receipts" aria-labelledby="receipts-title">
        <div className="decision-head">
          <div>
            <span className="demo-label">Recorded scenario · Hedera testnet</span>
            <h2 id="receipts-title">Receipts from the settled run</h2>
          </div>
          <Term k="Finished on testnet earlier and shown here from the public record. It is not happening now, and it is a different position from the later decision further down." side="left"><StateBadge tone="hold">HISTORICAL</StateBadge></Term>
        </div>
        <p className="decision-note">{proof && <span className="time-chip past">Settled {day(proof.trade.at)} · position #{proof.proposal.serial}</span>} These receipts are real testnet transactions from the depeg rehearsal. They use the team-seeded mock pair. Hover a link to see what it proves.</p>
        {proof ? <Walkthrough proof={proof} />
          : proofError ? <div className="demo-live" role="alert"><p>{proofError}</p>
            <button type="button" onClick={() => { setProofError(''); setRefresh(refresh + 1); }}>Retry verification</button></div>
            : <p role="status">Checking the receipts against Hedera…</p>}
      </section>

      <p className="demo-section-label">When the agents say no</p>
      <HederaDecision decision={hederaDecision} settledSerial={proof?.proposal.serial} />

      <p className="demo-section-label">Try it yourself · no wallet</p>
      <div className="demo-links"><a href="/desk?view=scenarios">Explore market scenarios</a></div>
      <UniswapPreview />
      <FundedEvaluation />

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
