'use client';

import { useEffect, useMemo, useState } from 'react';
import { dedupeActivity, decisionTrace, eventLinks, eventText, paymentSpend, validActivityEvent } from '../lib/activity';

const TYPES = new Set(['agent.started', 'proposal', 'score', 'risk.verdict', 'payment.settled',
  'position.changed', 'venue.transfer', 'hedge.updated', 'execution.receipt', 'agent.completed',
  'approval.requested', 'approval.owner', 'approval.auto', 'recenter.declined']);

function validEvent(value) {
  return validActivityEvent(value) && TYPES.has(value.type);
}

const short = (value) => value?.length > 20 ? value.slice(0, 8) + '…' + value.slice(-6) : value;

export default function EventStream({ paymentCap = null, initialEvents = [], owner = null, vault = null, title = 'Decision events' }) {
  const [events, setEvents] = useState(() => dedupeActivity(initialEvents.filter(validEvent)));
  const [connection, setConnection] = useState('connecting');
  const [mode, setMode] = useState('replay');
  const [sourceStatus, setSourceStatus] = useState('Connecting to the event source.');
  const [liveBudget, setLiveBudget] = useState(null);
  const [producers, setProducers] = useState({});
  const [statusAt, setStatusAt] = useState(null);

  function changeMode(next) {
    if (next === mode) return;
    setEvents([]);
    setConnection('connecting');
    setSourceStatus('Connecting to the event source.');
    setLiveBudget(null);
    setProducers({});
    setStatusAt(null);
    setMode(next);
  }

  useEffect(() => {
    const query = new URLSearchParams({ mode });
    if (owner) query.set('owner', owner);
    if (vault) query.set('vault', vault);
    const stream = new EventSource(`/api/events?${query}`);
    const onEvent = (message) => {
      try {
        const event = JSON.parse(message.data);
        if (!validEvent(event)) return;
        setEvents((current) => dedupeActivity([...current, event]).slice(-300));
      } catch { /* Ignore malformed stream frames; never execute them. */ }
    };
    const onStatus = (message) => {
      try {
        const status = JSON.parse(message.data);
        setProducers(status.producers ?? {});
        setStatusAt(status.observedAt ?? null);
        if (status.source === 'hedera-mirror-node') {
          const poll = Object.entries(status.producers ?? {}).map(([name, state]) => `${name} ${state}`).join(' · ');
          setSourceStatus(`Hedera testnet Mirror Node · ${poll}`);
          setLiveBudget(status.budget);
          return;
        }
        setSourceStatus(`Replay receipt history · live producers pending: ${Object.entries(status.producers ?? {})
          .filter(([, state]) => state === 'pending').map(([name]) => name).join(', ') || 'none'}`);
      } catch { setSourceStatus('Event source status is unavailable.'); }
    };
    stream.addEventListener('market-event', onEvent);
    stream.addEventListener('stream-status', onStatus);
    stream.onopen = () => setConnection('connected');
    stream.onerror = () => setConnection('reconnecting');
    return () => { stream.removeEventListener('market-event', onEvent); stream.removeEventListener('stream-status', onStatus); stream.close(); };
  }, [mode, owner, vault]);

  const lanes = useMemo(() => {
    const groups = new Map();
    for (const event of events) {
      if (event.type === 'payment.settled' || event.type === 'venue.transfer' || event.type === 'hedge.updated' ||
          (mode === 'replay' && ['position.changed', 'execution.receipt'].includes(event.type))) continue;
      const list = groups.get(event.actor) ?? [];
      list.push(event);
      groups.set(event.actor, list);
    }
    return [...groups.entries()].map(([actor, items]) => {
      const running = new Set();
      for (const { id, type, payload } of items) {
        if (type === 'agent.started') running.add(payload.job ?? id.replace(/:start$/, ''));
        if (type === 'agent.completed') running.delete(payload.job ?? id.replace(/:done$/, ''));
      }
      return { actor, active: running.size > 0, items: items.slice(-6) };
    });
  }, [events, mode]);
  const payments = useMemo(() => events.filter(({ type }) => type === 'payment.settled'), [events]);
  const spend = paymentSpend(events, liveBudget?.limit ?? paymentCap);
  const traces = useMemo(() => decisionTrace(events).slice(0, 6), [events]);
  const hedgeEvent = events.findLast(({ type }) => type === 'hedge.updated');
  const hedge = hedgeEvent?.payload;
  const pending = Object.entries(producers).filter(([, state]) => state === 'pending' || state === 'retrying');

  return <section className="card event-stream" aria-label="Agent event stream">
    <div className="section-head"><h2>{title}</h2>
      <span className={'stream-state ' + connection}><i aria-hidden="true" />{connection}</span></div>
    <label className="stream-mode">Event source <select value={mode} onChange={(event) => changeMode(event.target.value)}>
      <option value="replay">Recorded replay</option>
      <option value="live">Hedera testnet live</option>
    </select></label>
    <p className="stream-source-status" title={statusAt ? `Observed ${statusAt}` : undefined}>{sourceStatus}
      {statusAt && <small> · observed {new Date(statusAt).toISOString().slice(11, 19)} UTC</small>}</p>
    {pending.length > 0 && <p className="stream-pending" role="status">Pending producers: {pending.map(([name, state]) => `${name} (${state})`).join(', ')}. Missing events are not shown as zero.</p>}
    {lanes.length ? <div className="agent-lanes">{lanes.map(({ actor, active, items }) => <div className={'agent-lane' + (active ? ' working' : '')} key={actor}>
      <strong>{actor}{active && <span className="working-label"> · working</span>}</strong><ol>{items.map((event) => <li key={event.id} className={event.type === 'risk.verdict' && event.payload.status === 'VETO' ? 'veto' : ''}>
        <span>{eventText(event)}{eventLinks(event).map((link) => <a key={link.href} href={link.href} target="_blank" rel="noreferrer"> {link.label} ↗</a>)}</span>
        <time dateTime={event.at}>{new Date(event.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
      </li>)}</ol></div>)}</div> : <p className="stream-empty">Waiting for agent events.</p>}
    <div className="stream-details">
      <div><h3>Data spend</h3><p>{spend.summary}</p>
        {payments.map((event) => {
          const running = payments.filter((item) => Date.parse(item.at) <= Date.parse(event.at))
            .reduce((sum, item) => sum + (Number(item.payload.amount) || 0), 0);
          return <p className="stream-detail-row" key={event.id}>{eventText(event)} · {running.toFixed(4)} HBAR running
            {eventLinks(event).map((link) => <a key={link.href} href={link.href} target="_blank" rel="noreferrer">{link.label} ↗</a>)}</p>;
        })}</div>
      <div><h3>Decision trace</h3>{traces.length ? traces.map((trace) => <div className="stream-trace" key={trace.decisionId}>
        <p><b>{short(trace.decisionId)}</b> · {trace.events.length} events · {trace.receipts.length} receipts
          <time dateTime={trace.startedAt}>{new Date(trace.startedAt).toISOString().slice(11, 19)} UTC</time></p>
        <ol>{trace.events.slice(-4).map((event) => <li key={event.id}>{eventText(event)}
          {eventLinks(event).map((link) => <a key={link.href} href={link.href} target="_blank" rel="noreferrer"> {link.label} ↗</a>)}</li>)}</ol>
      </div>) : <p>No decision events in this stream.</p>}</div>
      <div><h3>Hedge</h3><p>{hedge ? `${hedge.afterPct ?? '—'}% base exposure (from ${hedge.beforePct ?? '—'}%)` : 'No hedge event in this run'}</p>
        {hedge?.reference && <p>{hedge.reference}{hedgeEvent.txUrl && <a href={hedgeEvent.txUrl} target="_blank" rel="noreferrer"> Swap receipt ↗</a>}</p>}
        {hedge && <div className="hedge-gauge" role="img" aria-label={`Base exposure ${hedge.afterPct} percent`}>
          <span style={{ width: `${Math.max(0, Math.min(100, Number(hedge.afterPct) || 0))}%` }} />
        </div>}
      </div>
    </div>
  </section>;
}
