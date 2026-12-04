'use client';

import { useCallback, useEffect, useState } from 'react';
import { Info } from '../brand';

// The same pinned input as packages/decision/fixtures/quant-scoring.json. The
// server recomputes it with the shared scoring module; the client only sends the
// input, never a score.
const SCORE_INPUT = {
  price: 190.5, hourlyVol: 0.012, halfWidth: 0.024,
  position: { liquidity: 1234.5, lower: 180, upper: 200 },
  venue: { flow: 150000, otherLiquidity: 5000000 },
  route: { size: 1000, hourlyVol: 0.012, urgent: false },
};

const stamp = (value) => value ? new Date(value).toISOString().slice(0, 19).replace('T', ' ') + ' UTC' : '—';
const short = (value) => value?.length > 26 ? `${value.slice(0, 12)}…${value.slice(-10)}` : value;
const statusTone = (status) => ['settled', 'approved', 'submitted'].includes(status) ? 'good'
  : ['vetoed', 'rejected', 'expired', 'failed'].includes(status) ? 'bad' : 'warn';

function rehearsal(owner, vault) {
  const now = Math.floor(Date.now() / 1000);
  const terms = {
    serial: '493', liquidity: '3000000000', positionLiquidity: '5000000000',
    amount0Min: '1', amount1Min: '1', nonce: '7', deadline: now + 1_800, maxHbarFee: '0',
  };
  return {
    owner, vault, network: 'hedera:testnet', asset: 'tsla', action: 'reduction',
    terms, expiresAt: new Date((now + 3_600) * 1000).toISOString(),
    proposal: 'Fork rehearsal: reduce the recorded SaucerSwap position by the exact liquidity.',
    mandate: { active: true, owner, vault, network: 'hedera:testnet', autoReduce: true, maxReductionBps: 6000,
      positionLiquidity: '5000000000', expiry: now + 7_200, maxHbarFee: '200000000', maxActionsPerDay: 2 },
    scoreInput: SCORE_INPUT,
  };
}

function DecisionRow({ decision, owner }) {
  const vetoes = decision.verdict?.status === 'VETO';
  return <li className="decision-row" data-testid={`decision-${decision.status}`}>
    <div className="decision-head"><b>{short(decision.id)}</b><em className={`position-badge ${statusTone(decision.status)}`}>{decision.status}</em></div>
    <p>{decision.proposal?.summary}</p>
    <dl>
      <div><dt>Owner</dt><dd>{decision.owner}</dd></div>
      <div><dt>Vault</dt><dd>{decision.vault}</dd></div>
      <div><dt>Network</dt><dd>{decision.network}</dd></div>
      <div><dt>Terms</dt><dd>serial {decision.terms?.serial} · liquidity {decision.terms?.liquidity} · nonce {decision.terms?.nonce} · deadline {stamp(new Date(Number(decision.terms?.deadline) * 1000).toISOString())}</dd></div>
      <div><dt>Quant</dt><dd>{decision.verdict?.status} · score {decision.scores?.output?.expectedNet} · <span data-testid="decision-fingerprint">{short(decision.quant?.sha256)}</span> @ {short(decision.quant?.commit)}</dd></div>
      <div><dt>Verdict</dt><dd className={vetoes ? 'loss' : 'gain'}>{vetoes ? `VETO · ${decision.verdict.reason}` : decision.verdict?.reason}</dd></div>
      <div><dt>Approval</dt><dd>{decision.approval?.transactionId ? <a href={`https://hashscan.io/testnet/transaction/${decision.approval.transactionId}`} target="_blank" rel="noreferrer">Owner approval ↗</a> : 'not yet recorded'}</dd></div>
      <div><dt>Submission</dt><dd>{decision.submission?.transactionId ? short(decision.submission.transactionId) : decision.status === 'approved' ? 'waiting for the restricted executor' : '—'}</dd></div>
      <div><dt>Receipt</dt><dd>{decision.receipt?.transactionId ? <a href={`https://hashscan.io/testnet/transaction/${decision.receipt.transactionId}`} target="_blank" rel="noreferrer">{decision.receipt.status} ↗</a> : decision.expired ? 'expired' : 'not yet confirmed'}</dd></div>
    </dl>
    {['pending-approval', 'approved'].includes(decision.status) && <div className="position-links">
      <a href={`/vault?decision=${encodeURIComponent(decision.id)}${owner ? `&owner=${encodeURIComponent(owner)}` : ''}${decision.vault ? `&vault=${encodeURIComponent(decision.vault)}` : ''}`} target="_blank" rel="noreferrer">
        {decision.status === 'pending-approval' ? 'Approve exact terms in the owner wallet ↗' : 'Open the confirmed approval and restricted executor status ↗'}
      </a>
    </div>}
  </li>;
}

export function DecisionPanel({ owner, vault }) {
  const [decisions, setDecisions] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!owner) return;
    try {
      const response = await fetch(`/api/desk/decisions?owner=${encodeURIComponent(owner)}`, { cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
      setDecisions(body.decisions ?? []);
      setStatus('ready');
      setError(null);
    } catch (reason) { setStatus('unavailable'); setError(reason.message); }
  }, [owner]);

  useEffect(() => { load(); const timer = setInterval(load, 10_000); return () => clearInterval(timer); }, [load]);

  async function create() {
    if (!owner || !vault) return;
    setBusy(true); setError(null);
    try {
      const response = await fetch('/api/desk/decisions', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(rehearsal(owner, vault)) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
      await load();
    } catch (reason) { setError(reason.message); } finally { setBusy(false); }
  }

  return <figure className="chartcard verified-card" data-testid="decision-panel">
    <figcaption><b>Owner-authorized decision lifecycle</b><Info>Proposal, deterministic scores, risk verdict, exact-terms owner approval, restricted submission and terminal receipt. A chat phrase never authorizes spend.</Info>
      <span className={`position-badge ${status === 'ready' ? 'good' : status === 'unavailable' ? 'bad' : ''}`}>{status === 'ready' ? `${decisions.length} DECISIONS` : status.toUpperCase()}</span></figcaption>
    {status === 'unavailable' && <div className="position-alert"><b>The decision ledger is unavailable.</b><p>{error ?? 'No decision is asserted.'}</p></div>}
    {error && status !== 'unavailable' && <p className="position-alert" role="alert">{error}</p>}
    <p className="position-note">This is a <b>fork rehearsal</b> until an operator supplies the selected vault's exact live nonce, position liquidity and mandate. Approval is bound to the owner, vault, network and terms hash; the restricted executor rechecks the mandate and journals its transaction before signing. Pausing playback never revokes the vault.</p>
    <div className="position-links"><button type="button" className="play" disabled={busy || !owner || !vault} onClick={create} data-testid="create-rehearsal">{busy ? 'Creating…' : 'Create fork-rehearsal decision'}</button></div>
    {decisions.length ? <ol className="decision-list">{decisions.map((decision) => <DecisionRow key={decision.id} decision={decision} owner={owner} />)}</ol>
      : status === 'ready' ? <p className="stream-empty">No decision has been proposed for this owner. This is an empty producer, not a settled action.</p> : null}
  </figure>;
}
