'use client';

import { useCallback, useEffect, useState } from 'react';
import { FundedEvaluation } from './funded-evaluation';
import { OwnerLink } from './owner-controls';
import { Info } from '../brand';

const stamp = (value) => value ? new Date(value).toISOString().slice(0, 19).replace('T', ' ') + ' UTC' : '—';
const short = (value) => value?.length > 26 ? `${value.slice(0, 12)}…${value.slice(-10)}` : value;
const statusTone = (status) => ['settled', 'approved', 'submitted'].includes(status) ? 'good'
  : ['vetoed', 'rejected', 'expired', 'failed'].includes(status) ? 'bad' : 'warn';

function DecisionRow({ decision, owner, compactView }) {
  const vetoes = decision.verdict?.status === 'VETO' || decision.risk?.status === 'VETO';
  const risk = decision.risk ?? null;
  const hcs = decision.coordination?.topic && risk?.verdictSequence
    ? `https://testnet.mirrornode.hedera.com/api/v1/topics/${decision.coordination.topic}/messages/${risk.verdictSequence}`
    : null;
  const terms = (
    <dl>
      <div><dt>Owner</dt><dd>{decision.owner}</dd></div>
      <div><dt>Vault</dt><dd>{decision.vault}</dd></div>
      <div><dt>Network</dt><dd>{decision.network}</dd></div>
      <div><dt>Decision expiry</dt><dd>{stamp(decision.expiresAt)}</dd></div>
      <div><dt>Terms</dt><dd>serial {decision.terms?.serial} · liquidity {decision.terms?.liquidity} · <span title="A one-time counter: this approval can be used for exactly one transaction.">nonce</span> {decision.terms?.nonce} · deadline {stamp(new Date(Number(decision.terms?.deadline) * 1000).toISOString())}</dd></div>
      <div><dt>Candidate</dt><dd>{decision.candidate?.id ?? '—'} · <span title="A fingerprint of the exact market inputs the agents decided on. If they change, the action is refused.">evidence</span> {short(decision.snapshotDigest ?? decision.snapshot?.digest)}</dd></div>
      <div><dt>Quant</dt><dd>{decision.verdict?.status} · {decision.scores?.output?.versusHold != null ? 'score versus hold ' + decision.scores.output.versusHold : 'expected net ' + (decision.scores?.output?.expectedNet ?? '—')} · <span data-testid="decision-fingerprint">{short(decision.quant?.sha256)}</span> @ {short(decision.quant?.commit)}</dd></div>
      <div><dt>Deterministic gate</dt><dd className={vetoes ? 'loss' : 'gain'}>{decision.verdict?.status} · {decision.verdict?.reason}</dd></div>
      <div><dt>Risk Officer</dt><dd className={risk?.status === 'VETO' ? 'loss' : ''} data-testid="decision-risk">
        {risk ? <>{risk.status} · {risk.reason}{risk.reviewer ? ` · reviewer ${risk.reviewer}` : ''}{risk.proposalSequence ? ` · proposal seq ${risk.proposalSequence} · verdict seq ${risk.verdictSequence}` : ''}</>
          : 'not yet published'}
        {hcs && <> · <a href={hcs} target="_blank" rel="noreferrer">HCS verdict ↗</a></>}
      </dd></div>
      <div><dt>Evidence</dt><dd>{short(decision.snapshotDigest ?? decision.snapshot?.digest)} · {decision.candidate?.id ?? '—'} · quant {short(decision.quant?.sha256)} @ {short(decision.quant?.commit)}</dd></div>
      <div><dt>Approval</dt><dd>{decision.approval?.transactionId ? <a href={`https://hashscan.io/testnet/transaction/${decision.approval.transactionId}`} target="_blank" rel="noreferrer">Owner approval ↗</a> : decision.proposal?.authorization === 'standing-reduction' ? 'Owner’s standing reduction mandate' : 'not yet recorded'}</dd></div>
      <div><dt>Submission</dt><dd>{decision.submission?.transactionId ? short(decision.submission.transactionId) : decision.status === 'approved' ? 'waiting for the restricted executor' : '—'}</dd></div>
      <div><dt>Receipt</dt><dd>{decision.receipt?.transactionId ? <a href={`https://hashscan.io/testnet/transaction/${decision.receipt.transactionId}`} target="_blank" rel="noreferrer">{decision.receipt.status} ↗</a> : decision.expired ? 'expired' : 'not yet confirmed'}</dd></div>
      {decision.error && <div><dt>{['vetoed', 'rejected', 'failed', 'expired'].includes(decision.status) ? 'Reason' : 'Pending note'}</dt><dd className={['vetoed', 'rejected', 'failed', 'expired'].includes(decision.status) ? 'loss' : ''}>{decision.error}</dd></div>}
      {decision.reconciliation && !decision.receipt && <div><dt>Reconciliation</dt><dd>{decision.reconciliation.state} · {decision.reconciliation.note ?? 'wait for the original transaction ID'}</dd></div>}
      {decision.receipt?.settlement && <div><dt>Settlement</dt><dd data-testid="decision-settlement">
        serial {decision.receipt.settlement.serial} · removed {decision.receipt.settlement.removedLiquidity} liquidity · remaining {decision.receipt.settlement.remainingLiquidity} · collected {decision.receipt.settlement.collected.join(' / ')} base units
      </dd></div>}
    </dl>
  );
  return <li className="decision-row" data-testid={`decision-${decision.status}`}>
    <div className="decision-head"><b>{short(decision.id)}</b><em className={`position-badge ${statusTone(decision.status)}`}>{decision.status}</em></div>
    <p>{decision.proposal?.summary}</p>
    {compactView ? <details className="owner-details"><summary>Decision details</summary>{terms}</details> : terms}
    {decision.proposal?.source === 'verified-testnet-operator' && ['pending-approval', 'approved'].includes(decision.status) && <div className="position-links">
      <OwnerLink decision={decision.id} owner={owner} vault={decision.vault}>
        {decision.status === 'pending-approval' ? 'Review exact terms' : 'View approval and executor status'}
      </OwnerLink>
    </div>}
  </li>;
}

export function DecisionPanel({ owner, vault, compactView = false }) {
  const [decisions, setDecisions] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    if (!owner) return;
    try {
      const response = await fetch(`/api/desk/decisions?owner=${encodeURIComponent(owner)}`, { cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
      setDecisions((body.decisions ?? []).filter((decision) => decision.vault === vault));
      setStatus('ready');
      setError(null);
    } catch (reason) { setStatus('unavailable'); setError(reason.message); }
  }, [owner, vault]);

  useEffect(() => { load(); const timer = setInterval(load, 10_000); return () => clearInterval(timer); }, [load]);

  return <figure className="chartcard verified-card" data-testid="decision-panel">
    {!compactView && <figcaption><b>Owner-authorized decision lifecycle</b><Info>Proposal, deterministic scores, risk verdict, exact-terms owner approval, restricted submission and terminal receipt. A chat phrase never authorizes spend.</Info>
      <span className={`position-badge ${status === 'ready' ? 'good' : status === 'unavailable' ? 'bad' : ''}`}>{status === 'ready' ? `${decisions.length} DECISIONS` : status.toUpperCase()}</span></figcaption>}
    {owner === '0.0.11720073' && vault === '0.0.11721194' && <FundedEvaluation />}
    {!compactView && vault !== '0.0.11721194' && <p><a href="/demo#funded-evaluation">Evaluate the funded Hedera vault ↗</a></p>}
    {compactView && status === 'loading' && <p role="status">Loading decisions…</p>}
    {status === 'unavailable' && <div className="position-alert"><b>The decision ledger is unavailable.</b><p>{error ?? 'No decision is asserted.'}</p></div>}
    {error && status !== 'unavailable' && <p className="position-alert" role="alert">{error}</p>}
    {!compactView && <p className="position-note">The operator prepares decisions from the selected vault. Review the exact terms in the owner wallet.</p>}
    {decisions.length ? <ol className="decision-list">{decisions.map((decision) => <DecisionRow key={decision.id} decision={decision} owner={owner} compactView={compactView} />)}</ol>
      : status === 'ready' ? <p className="stream-empty">No decisions for this vault yet.</p> : null}
  </figure>;
}
