'use client';

import { useEffect, useState } from 'react';
import { pct, plainCode, ProofLink, Reason, RiskReason, short, StateBadge, Term, time } from '../decision-display';

const fixed = (value, places = 6) => {
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(places) : value ?? '—';
};
const observedText = (value) => {
  if (value == null) return '—';
  if (typeof value !== 'object') return String(value);
  return Object.entries(value).map(([key, item]) => `${key} ${item}`).join(' · ');
};
async function loadDecision(signal) {
  const response = await fetch('/api/desk/live-decision?size=0.001', { cache: 'no-store', signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Unable to read the live decision.');
  return data;
}

export default function LiveDecision() {
  const [live, setLive] = useState(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    loadDecision(controller.signal).then(data => {
      if (!data.decision) throw new Error('The decision worker returned no decision.');
      if (!controller.signal.aborted) setLive(data);
    }).catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [revision]);
  function refresh() {
    setLive(null);
    setError('');
    setRevision(current => current + 1);
  }

  if (!live && !error) return <section id="live-decision" className="chartcard positioncard desk-live-decision decision-panel" aria-label="Live decision">
    <p role="status">Asking the three decision models about the current TSLA price and Uniswap quote. This takes a few seconds…</p>
  </section>;
  if (error) return <section id="live-decision" className="chartcard positioncard desk-live-decision decision-panel" aria-label="Live decision">
    <div role="alert"><p>{error}</p><button type="button" className="lp-open" onClick={refresh}>Retry market check</button></div>
  </section>;
  const { decision, cases = [], hedera, evidence = {}, rwa, tradingApi } = live;
  const reference = decision.inputs?.reference;
  const quote = decision.inputs?.quote;
  const afterHours = reference?.equityReference;
  const votes = decision.models?.votes ?? [];
  const failures = decision.models?.failures ?? [];
  const risk = decision.risk ?? {};
  const officer = decision.riskOfficer ?? risk.officer ?? live.riskReview ?? null;
  const deterministic = risk.deterministic ?? risk;
  const modelVerdict = officer?.model?.error ? 'UNAVAILABLE' : officer?.model?.modelVerdict ?? officer?.model?.verdict ?? officer?.status;
  const modelReason = officer?.model?.error ?? officer?.model?.modelReason ?? officer?.reason;
  const inactive = ['HOLD', 'ESCALATE'].includes(decision.outcome);
  const finalReason = decision.gate?.allowed === false && decision.outcome === 'HOLD'
    ? `Funds stayed in place because the market policy blocked execution: ${plainCode(decision.gate.reason ?? decision.gate.status)} (${decision.gate.reason ?? decision.gate.status}).`
    : decision.reasonedOutcome;
  const tone = decision.outcome === 'HOLD' || decision.outcome === 'ESCALATE' ? 'hold' : 'execute';
  return <section id="live-decision" className="chartcard positioncard desk-live-decision decision-panel" aria-labelledby="live-decision-title">
    <div className="decision-head">
      <div>
        <span className="demo-label"><span className="time-chip live">Live now</span> Robinhood Chain testnet · Uniswap v4</span>
        <h2 id="live-decision-title">TSLA / USDG market decision</h2>
      </div>
      <Term k={{ ESCALATE: 'escalate', HOLD: 'hold' }[decision.outcome] ?? 'The action the agents selected. It is a proposal: nothing is submitted from this page.'} side="left"><StateBadge tone={tone}>{decision.outcome}</StateBadge></Term>
    </div>
    <p className="decision-summary">{decision.gate?.summary || decision.reasonedOutcome}</p>
    {live.refresh?.stale && <p className="position-alert" role="status">Showing a previous decision. The refresh limit has been reached.</p>}
    <p className="decision-note">
      Decision <code title={decision.decisionId}>{short(decision.decisionId, 22)}</code> · {time(decision.createdAt)} · expires {time(decision.expiresAt)}.
      <button type="button" className="lp-open" onClick={refresh}>Refresh decision</button>
    </p>

    <div className="decision-grid">
      <article>
        <span>{afterHours ? 'After-hours token benchmark · Robinhood Chain mainnet' : 'Independent reference'}</span>
        <b>{reference?.quote?.mid ?? reference?.quote?.bid ?? '—'} USDG / TSLA</b>
        {afterHours ? <>
          <small>Sell quote for {reference.provider?.size} · block {reference.provider?.block}</small>
          <small>Equity reference {afterHours.mid} USDG / TSLA · {time(afterHours.observedAt)}</small>
          <small>Token quote observed {time(reference.marketObservationAt)}</small>
        </> : <><small>Bid {reference?.quote?.bid ?? '—'} · ask {reference?.quote?.ask ?? '—'} · Kraken USDG/USD {fixed(reference?.conversion?.mid)}</small>
        <small>Provider {time(reference?.provider?.generatedAt)} · observed {time(reference?.marketObservationAt)}</small></>}
        <StateBadge tone={reference?.status === 'live' ? 'ok' : 'hold'}>{reference?.session?.label ?? reference?.status ?? 'unavailable'}</StateBadge>
      </article>
      <article>
        <span>Executable Uniswap quote</span>
        <b>{quote?.size?.input ?? '—'} → {quote?.output?.formatted ?? '—'} USDG</b>
        <small>Minimum {quote?.minimumOut?.formatted ?? '—'} · fee {quote?.feeTier ?? '—'} · block {quote?.block?.number ?? '—'}</small>
        <small>Quoted {time(quote?.block?.timestamp)} · reference age {reference?.ageSeconds ?? '—'}s</small>
        <small title={quote?.quoter}>Quoter contract {short(quote?.quoter, 12)}</small>
      </article>
      {tradingApi && tradingApi.status !== 'not-configured' && <article className="wide" data-testid="trading-api-quote">
        <span>Uniswap Trading API quote · Robinhood Chain mainnet</span>
        <b>{tradingApi?.status === 'live' ? `${tradingApi.size?.input} → ${tradingApi.output?.formatted} ${tradingApi.output?.token}` : '—'}</b>
        <small>Price {tradingApi?.price ?? '—'} {tradingApi?.priceUnit ?? 'USDG / TSLA'} · gap to equity reference {tradingApi?.gapBps ?? '—'} bps</small>
        <small>Routing {tradingApi?.routing ?? '—'} · gas {tradingApi?.gasFeeUsd ? `$${tradingApi.gasFeeUsd}` : '—'} · fetched {time(tradingApi?.fetchedAt)}</small>
        <StateBadge tone={tradingApi?.status === 'live' ? 'ok' : 'hold'}>{tradingApi?.status === 'live' ? 'LIVE QUOTE' : 'UNAVAILABLE'}</StateBadge>
      </article>}
      <article>
        <span><Term k="divergence">Price gap</Term> vs policy</span>
        <b>{decision.gate?.divergenceBps ?? '—'} bps</b>
        <small>Limit {decision.gate?.policy?.maxDivergenceBps ?? 100} <Term k="bps">bps</Term> · <Reason code={decision.gate?.reason} fallback="valid" /></small>
        <small>Quote price {quote?.price ?? '—'} USDG / TSLA</small>
        <StateBadge tone={decision.gate?.allowed ? 'ok' : 'hold'}>{decision.gate?.allowed ? 'POLICY PASS' : 'NO ACTION'}</StateBadge>
      </article>
      <article>
        <span>Final disposition · {decision.outcome}</span>
        <b>{inactive ? 'No transaction' : 'Proposal only'}</b>
        <small>Proposal reviewed · {decision.selected?.label ?? decision.selected?.id ?? decision.outcome}</small>
        <small>{finalReason}</small>
        <small><Term k="gate">Deterministic gate</Term> for {decision.guardrail?.modelSelection ?? decision.selected?.id ?? 'the candidate'} · {deterministic.verdict ?? 'unavailable'}</small>
        {officer && <small data-testid="risk-officer">AI Risk Officer ({officer.model?.model ?? 'model'}) · <b>{modelVerdict}</b> · <RiskReason raw={modelReason} /></small>}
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
        <table className="decision-table" aria-label="Deterministic policy checks">
          <thead><tr><th>Check</th><th>Result</th><th>Observed</th></tr></thead>
          <tbody>{(deterministic.checks ?? []).map((check) => <tr key={check.id}>
            <td>{check.id.replaceAll('-', ' ')}</td><td><b className={check.pass ? 'pass' : 'fail'}>{check.pass ? 'PASS' : 'FAIL'}</b></td>
            <td>{observedText(check.observed)}</td>
          </tr>)}</tbody>
        </table>
        {officer && <div data-testid="risk-officer-review">
          <h4>AI Risk Officer <small>{officer.model?.model ?? 'Gemini Decision'}</small></h4>
          <p><b className={modelVerdict === 'APPROVE' ? 'pass' : 'fail'}>{modelVerdict}</b> · <RiskReason raw={modelReason} /></p>
          {officer.model && <table className="decision-table">
            <thead><tr><th>Question</th><th>Answer</th></tr></thead>
            <tbody>
              <tr><td>Exact evidence match</td><td>{pct(officer.model.evidenceMatch)}</td></tr>
              <tr><td>Safe to execute</td><td>{pct(officer.model.executionSafe)}</td></tr>
              <tr><td>Policy breach</td><td>{pct(officer.model.policyBreach)}</td></tr>
              <tr><td>Recorded state <Term k="digest">digest</Term></td><td><code title={officer.stateDigest}>{short(officer.stateDigest, 18)}</code></td></tr>
            </tbody>
          </table>}
          <p className="decision-note">The reviewer sees the exact proposal, Quant menu, custody, reference timestamps and policy limits. It cannot change the decision ID, calldata, fingerprint or expiry. Its verdict is advisory to the deterministic gate; the executor requires a current APPROVE and still rechecks the owner approval.</p>
        </div>}
        <p className="decision-note">The Risk Officer is independent of the selector. A deterministic veto cannot be overridden by a model vote.</p>
        <details className="decision-details">
          <summary>Why the Risk Officer escalated a passing proposal</summary>
          <p>Recorded synthetic case · 6 December. The reduction scored 139 quote base units above holding after costs.
            Gemini chose APPROVE and rated execution safety at 48.1%. The 50% threshold produced an ESCALATE verdict.</p>
          <ProofLink href="https://github.com/r0bops/MakerMind/blob/develop/docs/evidence/risk-officer-escalation-2026-12-06.json">Inspect the model response and Quant inputs</ProofLink>
        </details>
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
          <td><Reason code={candidate.reason} fallback="supported" /></td>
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
          <td><Reason code={item.reason} fallback="valid" /></td>
          <td>{item.synthetic ? 'synthetic control' : 'live provider'}</td>
        </tr>)}</tbody>
      </table>
    </details>

    <div className="decision-evidence">
      <h3>Public evidence</h3>
      <div className="demo-links" aria-label="Live decision evidence">
        <a href="https://github.com/r0bops/MakerMind/blob/develop/docs/JUDGE_GUIDE.md" target="_blank" rel="noreferrer">Judge evidence guide ↗</a>
        <ProofLink href={evidence.robinhoodMint} proves="The Uniswap position this live decision is about exists: this transaction minted it on Robinhood Chain testnet.">Robinhood NFT 1103185 mint</ProofLink>
        <ProofLink href={evidence.robinhoodNft} proves="Who holds the position NFT right now. The agents do not.">Robinhood NFT custody</ProofLink>
        <ProofLink href={evidence.benchmark} proves="How each of the three decision models scored on the recorded test cases, with the raw answers.">Model benchmark evidence</ProofLink>
        {evidence.riskOfficerVeto && <ProofLink href={evidence.riskOfficerVeto} proves="A recorded case where the AI Risk Officer vetoed a proposal, with its inputs and its full answer.">Risk Officer veto replay</ProofLink>}
      </div>
      <p className="decision-note"><span className="time-chip recorded">Recorded earlier · Hedera</span> Separate from the live read above: published records for the Hedera position.</p>
      <div className="demo-links" aria-label="Recorded Hedera evidence">
        {evidence.hederaPosition && <ProofLink href={evidence.hederaPosition} proves="The Hedera position is real: this transaction minted it into the owner's vault.">Hedera position #530 mint</ProofLink>}
        <ProofLink href={evidence.hederaVault ?? 'https://hashscan.io/testnet/contract/0.0.11721194'} proves="The vault contract that holds the Hedera position and limits what the executor can do.">Hedera demo vault</ProofLink>
        {evidence.hederaHcsProposal && <ProofLink href={evidence.hederaHcsProposal} proves="The Analyst's HOLD proposal, message 12 on the public Hedera log.">Published HOLD proposal (seq 12)</ProofLink>}
        {evidence.hederaHcsVerdict && <ProofLink href={evidence.hederaHcsVerdict} proves="The Risk Officer's verdict on that proposal, message 13, from a different account.">Published HOLD risk verdict (seq 13)</ProofLink>}
        {evidence.hederaTopic && <ProofLink href={evidence.hederaTopic} proves="Every message the agents published, in order, with consensus timestamps.">Hedera audit topic</ProofLink>}
      </div>
      <p className="decision-note">
        Hedera position read: {hedera?.status ?? 'unavailable'} · {hedera?.positions?.length ?? 0} position(s)
        {hedera?.positions?.map((position) => ` · #${position.serial} ${position.inRange ? 'in range' : 'out of range'}`)}
        {rwa?.summary ? ` · ${rwa.summary}` : ''}
      </p>
    </div>
  </section>;
}
