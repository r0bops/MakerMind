'use client';

import { useEffect, useState } from 'react';

const endpoint = '/api/desk/evaluations';
const running = phase => ['queued', 'publishing', 'tracking'].includes(phase);

export function FundedEvaluation({ linkedRequestId } = {}) {
  const [evaluation, setEvaluation] = useState(null);
  const [requestId, setRequestId] = useState(null);
  const [error, setError] = useState(null);
  const [ready, setReady] = useState(false);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    const id = linkedRequestId ?? requestId ?? new URLSearchParams(location.search).get('evaluation');
    async function refresh() {
      try {
        const response = await fetch(endpoint + (id ? '?request=' + encodeURIComponent(id) : ''), { cache: 'no-store', signal: controller.signal });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error);
        setEvaluation(body.evaluation);
        const waiting = running(body.evaluation?.phase) || (linkedRequestId && !body.evaluation);
        setError(body.online === false && waiting ? 'The evaluation worker is offline. The request is saved.' : null);
        if (waiting) timer = setTimeout(refresh, 2500);
      } catch (reason) {
        if (!controller.signal.aborted) { setError(reason.message); timer = setTimeout(refresh, 10_000); }
      } finally {
        if (!controller.signal.aborted) setReady(true);
      }
    }
    refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [requestId, linkedRequestId]);
  async function run() {
    setSending(true);
    try {
      const response = await fetch(endpoint, { method: 'POST' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      const url = new URL(location.href);
      url.searchParams.set('evaluation', body.requestId);
      history.replaceState(history.state, '', url);
      setEvaluation(previous => previous?.requestId === body.requestId ? previous : { phase: 'queued' });
      setRequestId(body.requestId);
      setError(null);
    } catch (reason) { setError(reason.message); }
    finally { setSending(false); }
  }
  const decision = evaluation?.decision;
  const id = evaluation?.decisionId;
  const status = decision?.status ?? (evaluation?.phase === 'publishing' ? 'Verifying HCS records' : evaluation?.outcome ?? (evaluation?.note ? 'Refreshing evidence' : 'Queued'));
  const descriptions = {
    'pending-approval': 'The risk verdict is published. The owner can review the exact reduction.',
    approved: decision?.proposal?.authorization === 'standing-reduction'
      ? 'The owner’s standing mandate covers this reduction. The executor is rechecking custody and the mandate.'
      : 'Owner approval is recorded. The restricted executor is checking the authorization.',
    submitting: 'The restricted executor is preparing the approved transaction.',
    submitted: 'Waiting for a verified Hedera receipt.',
    settled: 'The approved reduction has a confirmed settlement receipt.',
  };
  const reason = descriptions[decision?.status] ?? decision?.error ?? evaluation?.reason;
  const review = decision && '/desk?' + new URLSearchParams({ manage: 'vault', owner: decision.owner,
    vault: decision.vault, decision: id, evaluation: evaluation.requestId });
  return <section id="funded-evaluation" className="demo-live decision-panel" aria-label="Funded Hedera evaluation">
    <h3>{linkedRequestId ? 'LP decision after this buy' : 'Evaluate the funded Hedera position'}</h3>
    <p>SaucerSwap V2 · Hedera testnet vault 0.0.11721194</p>
    {linkedRequestId && !evaluation && !error && <p role="status">Waiting for the worker to evaluate this confirmed swap.</p>}
    {!linkedRequestId && <button type="button" className="demo-button" disabled={!ready || sending || running(evaluation?.phase)} onClick={run}>Run evaluation</button>}
    {error && <p role="alert">{error}</p>}
    {evaluation && !sending && <div data-request={evaluation.requestId} aria-live="polite">
      <p><b>{status}</b> · {reason ?? 'Waiting for the evaluation worker.'}</p>
      {evaluation.triggerReceipt && <p><a href={'https://hashscan.io/testnet/transaction/' + evaluation.triggerReceipt}>Triggering trader swap ↗</a></p>}
      {evaluation.modelUsage === 'skipped-policy' && <p>Policy check stopped the run before the Analyst or AI Risk Officer was called.</p>}
      {!!evaluation.models?.votes?.length && <p>Analyst votes · {evaluation.models.votes.map(vote => vote.label + ' ' + vote.choice).join(' · ')}</p>}
      {evaluation.candidates?.some(c => c.scoreOutput) && <details><summary>Quant · reduction economics</summary>
        <p>Assumes the pool moves to the reference price. Both portfolios use that price. Values are in millionths of mmrUSD.</p>
        {evaluation.candidates.filter(c => c.scoreOutput).map(c => <p key={c.id}>{c.label} · net versus keeping {c.scoreOutput.versusHold} · LP fees forgone {c.scoreOutput.foregoneFees} · network fee budget {c.scoreOutput.costs}</p>)}
      </details>}
      {evaluation.serial && <p>Position #{evaluation.serial} · {evaluation.block && <a href={'https://testnet.mirrornode.hedera.com/api/v1/blocks/' + evaluation.block}>Hedera testnet block {evaluation.block} ↗</a>}</p>}
      {id && <p>Decision <code style={{ overflowWrap: 'anywhere' }}>{id}</code></p>}
      {evaluation.coordination && <p>Analyst <a href={'https://hashscan.io/testnet/account/' + evaluation.coordination.analyst}>{evaluation.coordination.analyst}</a>
        {' · '}Risk Officer <a href={'https://hashscan.io/testnet/account/' + evaluation.coordination.risk}>{evaluation.coordination.risk}</a>
        {' · '}<a href={'https://hashscan.io/testnet/topic/' + evaluation.coordination.topic}>Decision topic ↗</a></p>}
      {evaluation.risk && <p>Risk Officer · {evaluation.risk.status} · {evaluation.risk.reason}</p>}
      {evaluation.hcs && <p><a href={'https://testnet.mirrornode.hedera.com/api/v1/topics/' + evaluation.hcs.topic + '/messages/' + evaluation.hcs.verdictSequence}>Published risk verdict ↗</a></p>}
      {evaluation.note && <p>{evaluation.note}</p>}
      {decision?.status === 'pending-approval' && !decision.expired && <a href={review} target="_blank" rel="noreferrer">Review and sign exact terms</a>}
      {decision?.approval?.transactionId && <p><a href={'https://hashscan.io/testnet/transaction/' + decision.approval.transactionId}>Owner approval ↗</a></p>}
      {decision?.submission?.transactionId && <p>Executor transaction · {decision.submission.transactionId}</p>}
      {decision?.receipt?.transactionId && <p><a href={'https://hashscan.io/testnet/transaction/' + decision.receipt.transactionId}>Settlement receipt · {decision.receipt.status} ↗</a></p>}
    </div>}
  </section>;
}
