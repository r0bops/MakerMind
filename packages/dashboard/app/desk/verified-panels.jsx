'use client';

import { useMemo } from 'react';
import { Info } from '../brand';
import { decisionTrace, eventLinks, eventText, paymentSpend } from '../../lib/activity';

const stamp = (value) => value ? new Date(value).toISOString().slice(0, 19).replace('T', ' ') + ' UTC' : 'not observed';
const usd = (raw, decimals = 6) => {
  if (raw == null) return '—';
  const text = BigInt(raw).toString().padStart(decimals + 1, '0');
  const whole = text.slice(0, -decimals);
  const fraction = text.slice(-decimals).replace(/0+$/, '');
  return `${whole}${fraction ? `.${fraction}` : ''}`;
};
const short = (value) => value?.length > 24 ? `${value.slice(0, 10)}…${value.slice(-8)}` : value;

export function SourceBadge({ descriptor, label }) {
  if (!descriptor) return <em className="position-badge">NO SOURCE</em>;
  const tone = descriptor.status === 'live' || descriptor.status === 'verified' ? 'good'
    : descriptor.status === 'unavailable' || descriptor.status === 'mismatch' ? 'bad' : 'warn';
  return <em className={`position-badge ${tone}`} title={descriptor.error ?? undefined}>{label ?? descriptor.status}{descriptor.stale ? ' · stale' : ''}</em>;
}

export function VerifiedActivity({ events = [], producers = {}, budget = null, observedAt = null, source = 'hedera-mirror-node' }) {
  const traces = useMemo(() => decisionTrace(events), [events]);
  const spend = paymentSpend(events, budget?.limit);
  const pending = Object.entries(producers).filter(([, state]) => state === 'pending' || state === 'retrying');
  return <figure className="chartcard verified-card" data-testid="verified-activity">
    <figcaption><b>Decision activity · one event stream</b><Info>Proposal, scores, risk verdict, x402 payment, submission and receipt, grouped by decision ID. Timestamps are the producer's original timestamps.</Info>
      <SourceBadge descriptor={{ status: 'live', source }} /></figcaption>
    <div className="verified-source">
      <span>Source <b>{source}</b></span><span>Observed <b>{stamp(observedAt)}</b></span>
      <span>Events <b>{events.length}</b></span><span>Decisions <b>{traces.length}</b></span>
    </div>
    {pending.length > 0 && <p className="position-alert" role="status"><b>Pending producers.</b> {pending.map(([name, state]) => `${name} is ${state}`).join(' · ')}. Missing events are not rendered as zero or as a fresh receipt.</p>}
    <div className="verified-spend"><b>Data spend</b> {spend.summary}
      <small>{spend.payments.length} settled payment{spend.payments.length === 1 ? '' : 's'} · cap from the owner budget</small></div>
    {traces.length ? <ol className="verified-traces">{traces.map((trace) => <li key={trace.decisionId}>
      <h3><span>{short(trace.decisionId)}</span><time dateTime={trace.startedAt}>{stamp(trace.startedAt)}</time></h3>
      <p>{trace.events.length} events · {trace.receipts.length} receipt{trace.receipts.length === 1 ? '' : 's'}{trace.payments.length ? ` · ${trace.payments.reduce((sum, item) => sum + (Number(item.payload.amount) || 0), 0).toFixed(4)} HBAR paid` : ''}</p>
      <ol>{trace.events.map((event) => <li key={event.id} className={event.type === 'risk.verdict' && event.payload.status === 'VETO' ? 'veto' : ''}>
        <span><b>{event.actor}</b> {eventText(event)}</span>
        <time dateTime={event.at}>{stamp(event.at)}</time>
        {eventLinks(event).map((link) => <a key={link.href} href={link.href} target="_blank" rel="noreferrer">{link.label} ↗</a>)}
      </li>)}</ol>
    </li>)}</ol> : <p className="stream-empty" data-testid="verified-activity-empty">No verified activity has been produced for this owner yet. The stream is connected; this is an empty producer, not a zero balance.</p>}
  </figure>;
}

export function ExposurePanel({ exposure }) {
  if (!exposure) return <figure className="chartcard verified-card" data-testid="exposure-panel"><figcaption><b>Shared exposure budget</b></figcaption><p className="position-wait">Reading the owner-scoped ledger…</p></figure>;
  if (exposure.status !== 'live') return <figure className="chartcard verified-card" data-testid="exposure-panel">
    <figcaption><b>Shared exposure budget</b><SourceBadge descriptor={{ status: exposure.status }} /></figcaption>
    <div className="position-alert" data-testid="exposure-unavailable"><b>The exposure ledger is unavailable.</b><p>{exposure.reason ?? 'No capacity, reservation or settlement is asserted.'}</p></div>
  </figure>;
  return <figure className="chartcard verified-card" data-testid="exposure-panel">
    <figcaption><b>Shared exposure budget</b><Info>One owner-scoped PostgreSQL ledger. Reserved exposure is held before signing; released exposure is returned; settled exposure remains live until a verified terminal receipt.</Info>
      <SourceBadge descriptor={{ status: 'live', source: exposure.source }} /></figcaption>
    <div className="position-meta"><span>Owner <b>{exposure.owner}</b></span><span>Valuation <b>{exposure.valuation}</b></span><span>Valid until <b>{stamp(exposure.validUntil)}</b></span></div>
    <div className="position-grid">
      <div><span>Capacity</span><b>{usd(exposure.capacity)}</b><small>USD micro-units</small></div>
      <div><span>Reserved</span><b data-testid="exposure-reserved">{usd(exposure.reserved)}</b><small>Awaiting a signature or receipt</small></div>
      <div><span>Settled</span><b data-testid="exposure-settled">{usd(exposure.settled)}</b><small>Verified live exposure</small></div>
      <div><span>Released</span><b data-testid="exposure-released">{usd(exposure.released)}</b><small>Cancelled or unsigned</small></div>
    </div>
    <p className="position-note">Available after reservations: <b>{usd(exposure.available)}</b>. A concurrent request that cannot fit is rejected with <code>EXPOSURE_LIMIT</code>; it is never over-reserved.</p>
    {exposure.entries?.length ? <div className="verified-table"><table><caption>Ledger entries</caption><thead><tr><th>Action</th><th>Venue</th><th>Kind</th><th>State</th><th>Amount</th><th>Transaction</th></tr></thead>
      <tbody>{exposure.entries.map((entry) => <tr key={entry.id}><td>{short(entry.id)}</td><td>{entry.venue}</td><td>{entry.kind}</td><td>{entry.state}</td><td>{usd(entry.amount)}</td>
        <td>{entry.transactionId ? short(entry.transactionId) : entry.terminalRef === 'unsigned' ? 'released' : '—'}</td></tr>)}</tbody></table></div>
      : <p className="position-note">No exposure entries for this owner.</p>}
  </figure>;
}

export function ShiftPanel({ shifts, error = null }) {
  if (!shifts) return <figure className="chartcard verified-card" data-testid="shift-panel"><figcaption><b>Coordinated venue shift</b></figcaption><p className="position-wait">Reading the venue settlement journal…</p></figure>;
  if (shifts.status === 'unavailable') return <figure className="chartcard verified-card" data-testid="shift-panel">
    <figcaption><b>Coordinated venue shift</b><SourceBadge descriptor={{ status: 'unavailable', error: shifts.reason ?? error }} /></figcaption>
    <div className="position-alert"><b>The venue shift journal is unavailable.</b><p>{shifts.reason ?? error ?? 'No shift is asserted.'}</p></div>
  </figure>;
  return <figure className="chartcard verified-card" data-testid="shift-panel">
    <figcaption><b>Coordinated venue shift</b><Info>One SaucerSwap reduction and one Robinhood Chain Uniswap mint under the shared budget. Each side keeps its own transaction link; the combined HCS record is published only after both receipts reconcile.</Info>
      <SourceBadge descriptor={{ status: shifts.status === 'empty' ? 'empty' : 'live', source: shifts.source }} /></figcaption>
    {shifts.shifts?.length ? <ol className="verified-traces">{shifts.shifts.map((shift) => <li key={`${shift.sourceTx}:${shift.destinationTx}`}>
      <h3><span>{short(shift.destinationTx)}</span><time dateTime={shift.at}>{stamp(shift.at)}</time></h3>
      <p>Reserved exposure <b>{usd(shift.exposure)}</b> · destination NFT <b>{shift.tokenId}</b></p>
      <div className="position-links">
        {shift.sourceUrl && <a href={shift.sourceUrl} target="_blank" rel="noreferrer">SaucerSwap reduction ↗</a>}
        {shift.destinationUrl && <a href={shift.destinationUrl} target="_blank" rel="noreferrer">Robinhood mint ↗</a>}
        {shift.hcsUrl ? <a href={shift.hcsUrl} target="_blank" rel="noreferrer">Combined HCS record ↗</a> : <span className="position-wait">Combined HCS publication pending</span>}
      </div>
    </li>)}</ol> : <div className="verified-empty" data-testid="shift-empty"><b>No reconciled shift for this owner.</b>
      <p>A standalone mint is not a venue shift. NFT 1103185 and HCS sequence 11 prove the position report; they do not prove a coordinated movement.</p></div>}
    <div className="position-alert"><b>Declined recentre.</b><p>The planner compares the recentre cost with the expected gain. When the gain does not exceed the cost it returns <code>HOLD · COST_EXCEEDS_EXPECTED_GAIN</code>; the desk shows the declined alternative rather than a fill.</p></div>
  </figure>;
}

export function ScoringPanel({ scoring }) {
  if (!scoring) return <figure className="chartcard verified-card" data-testid="scoring-panel"><figcaption><b>Quant fingerprint</b></figcaption><p className="position-wait">Reading the shared scoring implementation…</p></figure>;
  const status = scoring.verified ? 'verified' : scoring.recorded ? 'mismatch' : 'unavailable';
  return <figure className="chartcard verified-card" data-testid="scoring-panel">
    <figcaption><b>Quant code fingerprint</b><Info>The desk and the worker import one deterministic scoring module. The recorded SHA-256 and Git commit make the scores reproducible and detectable if the code changes.</Info>
      <SourceBadge descriptor={{ status }} /></figcaption>
    <div className="position-meta"><span>SHA-256 <b data-testid="scoring-hash">{scoring.sha256}</b></span><span>Commit <b data-testid="scoring-commit">{scoring.commit}</b></span></div>
    <p className="position-note">Verify with <code>{scoring.verifyCommand}</code>. The command reproduces the fixture scores or fails on a fingerprint mismatch.</p>
    <details className="position-raw"><summary>Recorded scores</summary><pre>{JSON.stringify(scoring.scores, null, 2)}</pre></details>
  </figure>;
}
