// One event shape for the scene, the chat rail, the /vault activity card and the
// verified desk. The producers may add fields, but the dashboard never invents an
// event or a receipt: an event without a stable ID and timestamp is ignored.

export const ACTIVITY_TYPES = new Set([
  'agent.started', 'proposal', 'score', 'risk.verdict', 'payment.settled', 'position.changed',
  'venue.transfer', 'hedge.updated', 'execution.receipt', 'agent.completed', 'approval.requested',
  'approval.owner', 'approval.auto', 'recenter.declined',
]);

const MAX_ID = 180;
const MAX_ACTOR = 80;

export function validActivityEvent(value) {
  return Boolean(value) && typeof value.id === 'string' && value.id.length > 0 && value.id.length <= MAX_ID &&
    typeof value.at === 'string' && Number.isFinite(Date.parse(value.at)) &&
    ACTIVITY_TYPES.has(value.type) && typeof value.actor === 'string' && value.actor.length <= MAX_ACTOR &&
    typeof value.decisionId === 'string' && value.decisionId.length <= MAX_ID &&
    value.payload && typeof value.payload === 'object' && !Array.isArray(value.payload);
}

export function normalizeActivityEvent(value, fallback = {}) {
  if (!value || typeof value !== 'object') return null;
  const event = {
    ...value,
    id: value.id ?? fallback.id,
    at: value.at ?? fallback.at,
    type: value.type ?? fallback.type,
    actor: value.actor ?? fallback.actor,
    decisionId: value.decisionId ?? value.id ?? fallback.decisionId,
    source: value.source ?? fallback.source ?? 'unknown',
    network: value.network ?? fallback.network ?? 'unknown',
    owner: value.owner ?? fallback.owner ?? null,
    vault: value.vault ?? fallback.vault ?? null,
    payload: value.payload && typeof value.payload === 'object' ? value.payload : {},
  };
  return validActivityEvent(event) ? event : null;
}

export function dedupeActivity(events) {
  const byId = new Map();
  for (const event of events) {
    const normalized = normalizeActivityEvent(event);
    if (!normalized) continue;
    const prior = byId.get(normalized.id);
    // A reconnect may repeat the same immutable record. Keep the first copy, which
    // preserves the producer's original timestamp. If a producer retries a frame
    // with a later observation time, keep the newer copy only for the same terms.
    if (!prior || Date.parse(normalized.at) < Date.parse(prior.at)) byId.set(normalized.id, normalized);
  }
  return [...byId.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
}

export function paymentSpend(events, cap = null) {
  const payments = events.filter(({ type }) => type === 'payment.settled');
  const hbar = payments.filter(({ payload }) => String(payload.asset ?? '').toUpperCase() === 'HBAR')
    .reduce((sum, event) => sum + (Number(event.payload.amount) || 0), 0);
  return {
    payments,
    spent: hbar,
    cap: cap == null ? null : Number(cap),
    summary: cap == null ? `${hbar.toFixed(4)} HBAR recorded` : `${hbar.toFixed(4)} HBAR of ${Number(cap)} HBAR cap`,
  };
}

export function decisionTrace(events) {
  const groups = new Map();
  for (const event of events) {
    const id = event.decisionId;
    const group = groups.get(id) ?? { decisionId: id, events: [], payments: [], receipts: [], startedAt: event.at, updatedAt: event.at };
    group.events.push(event);
    if (event.type === 'payment.settled') group.payments.push(event);
    if (event.txUrl || event.sourceTxUrl) group.receipts.push(event);
    if (Date.parse(event.at) < Date.parse(group.startedAt)) group.startedAt = event.at;
    if (Date.parse(event.at) > Date.parse(group.updatedAt)) group.updatedAt = event.at;
    groups.set(id, group);
  }
  return [...groups.values()].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

const riskVerbs = new Map([['APPROVE', 'approved'], ['VETO', 'vetoed'], ['ESCALATE', 'escalated']]);

export function eventText(event) {
  const p = event.payload ?? {};
  const scope = event.network === 'local-replay' || event.source === 'decision-replay' ? ' · model replay' : '';
  switch (event.type) {
    case 'agent.started': return `${event.actor} started ${p.task ?? 'work'}${scope}`;
    case 'proposal': return `${event.actor} proposed ${p.task ?? p.action ?? 'an action'}`;
    case 'score': {
      if (Array.isArray(p.options)) {
        const best = p.options.find(({ chosen }) => chosen) ?? p.options[0];
        return `${event.actor} scored ${p.options.length} actions. ${best?.label ?? 'Best'}: ${Number(best?.score ?? 0).toFixed(2)} an hour against keeping.`;
      }
      return `${event.actor} scored ${p.action ?? 'an alternative'} at ${p.score ?? '—'}`;
    }
    case 'risk.verdict': return `${event.actor} ${riskVerbs.get(p.status) ?? 'reported an unknown verdict for'} ${p.action ?? 'the proposal'}${p.reason ? ` · ${p.reason}` : ''}`;
    case 'payment.settled': return `${event.actor} paid ${p.amount ?? '—'} ${p.asset ?? ''} for ${p.resource ?? 'data'}`;
    case 'position.changed': return p.newSerial ? `Range replaced · NFT ${p.oldSerial} → ${p.newSerial} · ticks ${p.lower} to ${p.upper}`
      : p.change === 'reduce' ? `${event.actor} withdrew ${p.removed ?? '—'} from ${p.venue ?? 'the venue'} to the vault`
        : `${event.actor} changed liquidity by ${p.removed ?? '—'} units · ${p.venue ?? 'venue not specified'}`;
    case 'venue.transfer': {
      const amount = `${p.amount ?? '—'} ${p.asset ?? ''}`;
      const route = p.from ? `${p.from} → ${p.venue}` : p.venue;
      if (p.status === 'IN_TRANSIT') return `${amount} in transit · ${route}`;
      if (p.status === 'DELIVERED') return `${amount} delivered · ${route}`;
      if (p.status === 'REVERTED') return `Bridge send reverted · ${route}`;
      if (p.status === 'SETTLED') return `Liquidity moved · ${route} · ${amount} reserved exposure · NFT ${p.tokenId}`;
      return `${event.actor} moved ${amount} to ${p.venue ?? 'another venue'} · ${p.status ?? 'pending'}`;
    }
    case 'hedge.updated': return `Hedge exposure ${p.beforePct ?? '—'}% → ${p.afterPct ?? '—'}%`;
    case 'execution.receipt': return `Execution ${p.status ?? 'recorded'} · ${p.amount ?? '—'} ${p.asset ?? ''}`;
    case 'agent.completed': {
      if (p.outcome === 'FAILED') return `${event.actor} could not complete ${p.task ?? 'the task'}${scope}`;
      if (p.outcome === 'ACTIVITY_EXPIRED') return `${event.actor} activity expired while ${p.task ?? 'working'}${scope}`;
      return `${event.actor} completed ${p.task ?? 'work'}${scope}`;
    }
    case 'approval.requested': return `Needs your approval: ${p.action ?? 'an action'}`;
    case 'approval.owner': return p.approved ? 'Owner approved the exact action.' : 'Owner rejected the action.';
    case 'approval.auto': return `Inside the guardrail. ${p.action ?? 'The action'} approved automatically.`;
    case 'recenter.declined': return `Recentre declined · cost ${p.cost ?? '—'} exceeds expected gain ${p.gain ?? '—'}`;
    default: return event.type;
  }
}

export function eventLinks(event) {
  const links = [];
  const isHcs = (href) => /mirrornode\.hedera\.com\/api\/v1\/topics\//.test(href);
  if (event.txUrl) links.push({ href: event.txUrl,
    label: event.type === 'payment.settled' ? 'Payment receipt' : isHcs(event.txUrl) ? 'HCS evidence' : 'Receipt' });
  if (event.sourceTxUrl) links.push({ href: event.sourceTxUrl,
    label: isHcs(event.sourceTxUrl) ? 'Source HCS evidence' : 'Source receipt' });
  return links;
}

export function eventMessage(event, { spend = null, cap = null } = {}) {
  const p = event.payload ?? {};
  const say = (text, flow = null, extra = {}) => ({ text, flow, ...extra });
  const links = eventLinks(event);
  if (event.type === 'proposal') return say(eventText(event), { from: event.actor, to: 'Quant', kind: 'info', label: 'PROPOSAL' }, { links });
  if (event.type === 'score') return say(eventText(event), { from: event.actor === 'Quant engine' ? 'Quant' : event.actor, to: 'Risk Officer', kind: 'info', label: 'SCORES' }, { links });
  if (event.type === 'risk.verdict' && !['APPROVE', 'VETO'].includes(p.status)) {
    if (p.status !== 'ESCALATE') return say(eventText(event), null, { links });
    return say(eventText(event), { from: event.actor, to: 'Owner', kind: 'info', label: 'ESCALATE' }, { ask: true, links });
  }
  if (event.type === 'risk.verdict') return p.status === 'VETO'
    ? say(eventText(event), { from: event.actor === 'Risk Officer' ? 'Risk Officer' : event.actor, to: 'Analyst', kind: 'veto', label: 'VETO' }, { veto: true, links })
    : say(eventText(event), { from: event.actor === 'Risk Officer' ? 'Risk Officer' : event.actor, to: 'Owner', kind: 'info', label: 'APPROVED' }, { links });
  if (event.type === 'payment.settled') {
    const running = spend == null ? '' : ` · ${Number(spend).toFixed(4)} HBAR${cap == null ? '' : ` of ${Number(cap)}`} spent`;
    return say(`${eventText(event)}${running}`, { from: 'Analyst', to: 'Data', kind: 'pay', amount: p.amount, packets: [
      { from: 'Analyst', to: 'Data', label: 'GET /volatility', kind: 'info' },
      { from: 'Data', to: 'Analyst', label: '402 Payment Required', kind: 'veto', delay: 1.5 },
      { from: 'Analyst', to: 'Data', label: `PAY ${p.amount} ℏ`, kind: 'pay', delay: 3.0 }] }, { hold: 5200, links });
  }
  if (event.type === 'execution.receipt' || event.type === 'position.changed' || event.type === 'venue.transfer') {
    return say(eventText(event), { from: 'Executor', to: 'all', kind: 'info', label: 'SETTLED' },
      { capital: { venues: p.venues ?? (p.venue?.includes('→') ? ['robinhood', 'saucerswap'] : ['vault']), direction: p.direction ?? 'range' }, links });
  }
  if (event.type === 'hedge.updated') return say(eventText(event), { from: 'Quant', to: 'Owner', kind: 'info', label: 'HEDGE' }, { links });
  if (event.type === 'recenter.declined') return say(eventText(event), { from: 'Risk Officer', to: 'Analyst', kind: 'veto', label: 'NO RECENTRE' }, { veto: true, links });
  if (event.type === 'approval.requested') return say(eventText(event), { from: 'Risk Officer', to: 'Owner', kind: 'test', label: 'APPROVE?' }, { ask: true, links });
  if (event.type === 'approval.owner') return say(eventText(event), p.approved ? { from: 'Owner', to: 'Executor', kind: 'info', label: 'GO' }
    : { from: 'Owner', to: 'Analyst', kind: 'veto', label: 'REJECTED' }, { links });
  if (event.type === 'approval.auto') return say(eventText(event), { from: 'Owner', to: 'Executor', kind: 'info', label: 'GO · AUTO' }, { links });
  if (event.type === 'agent.started' || event.type === 'agent.completed') return say(eventText(event), null, { links });
  return say(eventText(event), null, { links });
}
