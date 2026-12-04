'use client';

import { useEffect, useMemo, useState } from 'react';

const TYPES = new Set(['agent.started', 'proposal', 'score', 'risk.verdict', 'payment.settled',
  'position.changed', 'venue.transfer', 'hedge.updated', 'execution.receipt', 'agent.completed']);

function validEvent(value) {
  return value && typeof value.id === 'string' && value.id.length <= 160 &&
    typeof value.at === 'string' && Number.isFinite(Date.parse(value.at)) && TYPES.has(value.type) &&
    typeof value.actor === 'string' && value.actor.length <= 80 &&
    typeof value.decisionId === 'string' && value.decisionId.length <= 160 &&
    value.payload && typeof value.payload === 'object' && !Array.isArray(value.payload);
}

function eventText(event) {
  const p = event.payload;
  switch (event.type) {
    case 'agent.started': return `${event.actor} started ${p.task ?? 'work'}`;
    case 'proposal': return `${event.actor} proposed ${p.action ?? 'an action'}`;
    case 'score': return `${event.actor} scored ${p.action ?? 'an alternative'} at ${p.score ?? '—'}`;
    case 'risk.verdict': return `${event.actor} ${p.status === 'VETO' ? 'vetoed' : 'approved'} ${p.action ?? 'the proposal'}${p.reason ? ` · ${p.reason}` : ''}`;
    case 'payment.settled': return `${event.actor} paid ${p.amount ?? '—'} ${p.asset ?? ''} for ${p.resource ?? 'data'}`;
    case 'position.changed': return `${event.actor} changed liquidity by ${p.removed ?? '—'} units · ${p.venue ?? 'venue not specified'}`;
    case 'venue.transfer': return `${event.actor} moved ${p.amount ?? '—'} ${p.asset ?? ''} to ${p.venue ?? 'another venue'} · ${p.status ?? 'pending'}`;
    case 'hedge.updated': return `Hedge exposure ${p.beforePct ?? '—'}% → ${p.afterPct ?? '—'}%`;
    case 'execution.receipt': return `Execution ${p.status ?? 'recorded'} · ${p.amount ?? '—'} ${p.asset ?? ''}`;
    case 'agent.completed': return `${event.actor} completed ${p.task ?? 'work'}`;
    default: return event.type;
  }
}

export default function EventStream({ paymentCap = null, initialEvents = [] }) {
  const [events, setEvents] = useState(initialEvents.filter(validEvent));
  const [connection, setConnection] = useState('connecting');
  const [sourceStatus, setSourceStatus] = useState('Waiting for the replay event source.');
  useEffect(() => {
    const stream = new EventSource('/api/events');
    const onEvent = (message) => {
      try {
        const event = JSON.parse(message.data);
        if (!validEvent(event)) return;
        setEvents((current) => current.some((item) => item.id === event.id)
          ? current : [...current, event].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(-200));
      } catch { /* Ignore malformed stream frames; never execute them. */ }
    };
    const onStatus = (message) => {
      try {
        const status = JSON.parse(message.data);
        setSourceStatus(`Replay receipt history · live producers pending: ${Object.entries(status.producers ?? {})
          .filter(([, state]) => state === 'pending').map(([name]) => name).join(', ') || 'none'}`);
      } catch { setSourceStatus('Event source status is unavailable.'); }
    };
    stream.addEventListener('market-event', onEvent);
    stream.addEventListener('stream-status', onStatus);
    stream.onopen = () => setConnection('connected');
    stream.onerror = () => setConnection('reconnecting');
    return () => { stream.removeEventListener('market-event', onEvent); stream.removeEventListener('stream-status', onStatus); stream.close(); };
  }, []);

  const lanes = useMemo(() => {
    const groups = new Map();
    for (const event of events) {
      if (event.type === 'payment.settled' || event.type === 'position.changed' || event.type === 'venue.transfer' ||
          event.type === 'hedge.updated' || event.type === 'execution.receipt') continue;
      const list = groups.get(event.actor) ?? [];
      list.push(event);
      groups.set(event.actor, list);
    }
    return [...groups.entries()].map(([actor, items]) => {
      const started = items.map(({ type }, index) => type === 'agent.started' ? index : -1).filter((i) => i >= 0).at(-1) ?? -1;
      const completed = items.map(({ type }, index) => type === 'agent.completed' ? index : -1).filter((i) => i >= 0).at(-1) ?? -1;
      return { actor, active: started > completed, items: items.slice(-6) };
    });
  }, [events]);
  const payments = useMemo(() => events.filter(({ type }) => type === 'payment.settled'), [events]);
  const spent = payments.filter(({ payload }) => String(payload.asset).toUpperCase() === 'HBAR')
    .reduce((sum, item) => sum + (Number(item.payload.amount) || 0), 0);
  const hedge = [...events].reverse().find(({ type }) => type === 'hedge.updated')?.payload;

  return <section className="card event-stream" aria-label="Agent event stream">
    <div className="section-head"><h2>Decision events</h2>
      <span className={'stream-state ' + connection}><i aria-hidden="true" />{connection}</span></div>
    <p className="stream-source-status">{sourceStatus}</p>
    {lanes.length ? <div className="agent-lanes">{lanes.map(({ actor, active, items }) => <div className={'agent-lane' + (active ? ' working' : '')} key={actor}>
      <strong>{actor}{active && <span className="working-label"> · working</span>}</strong><ol>{items.map((event) => <li key={event.id} className={event.type === 'risk.verdict' && event.payload.status === 'VETO' ? 'veto' : ''}>
        <span>{eventText(event)}{event.txUrl && <a href={event.txUrl} target="_blank" rel="noreferrer"> Evidence ↗</a>}</span>
        <time dateTime={event.at}>{new Date(event.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
      </li>)}</ol></div>)}</div> : <p className="stream-empty">Waiting for agent events. Replay history appears here when the stream connects.</p>}
    <div className="stream-details">
      <div><h3>Data spend</h3><p>{payments.length ? `${spent.toFixed(4)} HBAR${paymentCap == null ? ' recorded' : ` of ${paymentCap} HBAR cap`}` : 'No payment event in this replay'}</p>
        {payments.map((event) => <p className="stream-detail-row" key={event.id}>{eventText(event)}
          {event.txUrl && <a href={event.txUrl} target="_blank" rel="noreferrer">Receipt ↗</a>}</p>)}</div>
      <div><h3>Portfolio changes</h3>{events.filter(({ type }) => ['position.changed', 'venue.transfer', 'execution.receipt'].includes(type)).slice(-5).map((event) =>
        <p className="stream-detail-row" key={event.id}>{eventText(event)}{event.txUrl && <a href={event.txUrl} target="_blank" rel="noreferrer">Receipt ↗</a>}</p>)}
        {!events.some(({ type }) => ['position.changed', 'venue.transfer', 'execution.receipt'].includes(type)) && <p>No new movement recorded.</p>}
      </div>
      <div><h3>Hedge</h3><p>{hedge ? `${hedge.afterPct ?? '—'}% base exposure (from ${hedge.beforePct ?? '—'}%)` : 'No hedge event in this run'}</p>
        {hedge && <div className="hedge-gauge" role="img" aria-label={`Base exposure ${hedge.afterPct} percent`}>
          <span style={{ width: `${Math.max(0, Math.min(100, Number(hedge.afterPct) || 0))}%` }} />
        </div>}
      </div>
    </div>
  </section>;
}
