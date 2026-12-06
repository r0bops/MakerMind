'use client';

import { useEffect, useRef, useState } from 'react';

const tones = { Analyst: 'var(--analyst)', 'Quant engine': 'var(--quant)', 'Risk Officer': 'var(--risk)', Executor: 'var(--executor)' };
export default function WorkerLog({ actor, identity, onClose }) {
  const dialog = useRef(null);
  const [jobs, setJobs] = useState([]);
  const [status, setStatus] = useState('Connecting…');
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let stopped = false, timer;
    const request = new AbortController();
    async function read() {
      try {
        const response = await fetch('/api/desk/workers?actor=' + encodeURIComponent(actor), { cache: 'no-store', signal: request.signal });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (stopped) return;
        setJobs(data.jobs); setStatus('Live · refreshes every second');
      } catch {
        if (stopped) return;
        setStatus('Worker journal unavailable. Reconnecting…');
      }
      timer = setTimeout(read, 1000);
    }
    read();
    return () => { stopped = true; request.abort(); clearTimeout(timer); };
  }, [actor]);
  const lines = jobs.flatMap(job => [
    { job, at: job.started, state: 'Started' },
    ...(job.ended ? [{ job, at: job.ended, state: { COMPLETED: 'Completed', FAILED: 'Failed', ACTIVITY_EXPIRED: 'Expired' }[job.outcome] ?? job.outcome }] : []),
  ]).sort((a,b) => Date.parse(b.at) - Date.parse(a.at));
  const live = status.startsWith('Live');
  return <dialog className="worker-log" style={{ '--worker-accent': tones[actor] }} ref={dialog} aria-labelledby="worker-log-title"
    onCancel={onClose} onClick={event => { if (event.target === dialog.current) {
      const box = dialog.current.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) onClose();
    } }}>
    <header className="worker-titlebar">
      <span className="worker-prompt" aria-hidden="true">›_</span>
      <h2 id="worker-log-title">{actor}<span> · worker log</span></h2>
      <button type="button" onClick={onClose} aria-label="Close worker log">×</button>
    </header>
    {identity && <nav className="worker-identity" aria-label={actor + ' testnet identity'}>
      <a href={'https://hashscan.io/testnet/account/' + identity.account} target="_blank" rel="noreferrer">{identity.account} ↗</a>
      {identity.profileTopic && <a href={'https://hashscan.io/testnet/topic/' + identity.profileTopic} target="_blank" rel="noreferrer">HCS-11 profile ↗</a>}
    </nav>}
    <div className="worker-output" tabIndex={0} role="region" aria-label={actor + ' log output'}>
      {lines.length ? <ol>{lines.map(({ job, at, state }) => <li key={job.id + state}>
        <div className="worker-line">
          <time dateTime={at}>{new Date(at).toISOString().slice(0, 19).replace('T', ' ')}Z</time>
          <strong data-state={state}>[{state}]</strong>
        </div>
        <p className="worker-task">{job.task}</p>
        {state === 'Completed' && job.summary && <p className="worker-result">{job.summary}</p>}
        <small>{job.source === 'desk-scenario' ? 'Scenario AI review' : job.source === 'local-model-replay' ? 'Local model replay' : 'Testnet worker'} · {job.decision}</small>
      </li>)}</ol> : live && <p className="worker-empty">No jobs recorded for this worker and desk owner yet.</p>}
    </div>
    <footer className="worker-status" role="status" data-live={live}>
      <span aria-hidden="true" />{status}
    </footer>
  </dialog>;
}
