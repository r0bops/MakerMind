'use client';

import { useEffect, useRef, useState } from 'react';

const riskCheckLabels = {
  'model-verdict': 'Reviewer supports the proposal',
  'evidence-match': 'Evidence matches the proposal',
  'execution-safety': 'Behavior fits this scenario',
  'policy-headroom': 'Within policy limits',
};

export default function ScenarioReview({ input, onReview }) {
  const key = JSON.stringify(input);
  const request = useRef(null);
  const [result, setResult] = useState(null);
  useEffect(() => () => request.current?.abort(), [key]);
  const current = result?.key === key ? result : null;
  async function run() {
    onReview?.();
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setResult({ key, pending: true });
    try {
      const res = await fetch('/api/desk/scenario-review?step=' + encodeURIComponent(key), { method: 'POST', signal: controller.signal });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Review unavailable.');
      if (!controller.signal.aborted) setResult({ key, body });
    } catch (error) {
      if (!controller.signal.aborted) setResult({ key, error: error.message });
    }
  }
  const body = current?.body;
  return <section className="scenario-review" aria-label="AI review of this step">
    <button type="button" disabled={current?.pending} onClick={run}>{current?.pending ? 'Reviewing this step…' : body ? 'Refresh AI review' : 'Ask AI about this step'}</button>
    <small>Read-only second opinion on the displayed step.</small>
    {current?.error && <p role="alert">{current.error}</p>}
    {body && <div aria-live="polite"><p><b>Analyst recommendation · {body.recommendation}</b></p>
      {body.votes.map(v => <p key={v.label}>{v.label} · {v.choice} · {Math.round(v.confidence * 100)}% confidence</p>)}
      {body.unavailable.length > 0 && <p>Unavailable · {body.unavailable.join(', ')}</p>}
      <p>{body.reason}</p>
      <p><b>AI Risk Officer · {body.risk.status}</b> on the Analyst’s {body.recommendation} recommendation · {body.risk.available ? body.risk.model : 'review unavailable'}</p>
      {body.risk.available && <details><summary>Risk checks for {body.recommendation}</summary>{body.risk.checks.map(c =>
        <p key={c.id}>{riskCheckLabels[c.id] ?? c.id} · {c.pass ? 'Passed' : 'Failed'} ({String(c.observed)})</p>)}</details>}
      <small>{body.cached ? 'Cached review of these inputs' : 'Requested from the model provider'} · executor idle during review</small>
    </div>}
  </section>;
}
