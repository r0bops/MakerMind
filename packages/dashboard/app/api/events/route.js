import decision from '../../../../decision/fixtures/hedera-decision-run.json.result.json';
import depeg from '../../../../decision/fixtures/hedera-depeg-desk-run.json';
import hedge from '../../../../decision/fixtures/hedera-spot-hedge-run.json';
import signal from '../../../../decision/fixtures/hedera-x402-signal-run.json';
import venueReplay from '../../../../decision/fixtures/saucerswap-replay.json';
import { replayDecision } from '../../../../decision/replay.mjs';
import { formatUnits } from 'ethers';
import { hederaActivity } from '../../../lib/hedera-activity.js';
import { DEFAULT_HEDERA_OWNER, DEFAULT_VAULT } from '../../../lib/verified.js';
import { dedupeActivity } from '../../../lib/activity.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const txUrl = (id) => `https://hashscan.io/testnet/transaction/${id}`;
const messageUrl = (topic, sequence) => `https://testnet.mirrornode.hedera.com/api/v1/topics/${topic}/messages/${sequence}`;
const isoFromTx = (id) => {
  const match = /@(\d{10})\.(\d{9})$/.exec(id ?? '');
  return match ? new Date(Number(match[1]) * 1000 + Number(match[2]) / 1e6).toISOString() : null;
};
const isoFromEpoch = (value) => Number.isFinite(Number(value)) ? new Date(Number(value) * 1000).toISOString() : null;
const RECORDED_OWNER = 'public-record';

function event(id, at, type, actor, decisionId, payload, extra = {}) {
  if (!at) return null;
  return { id, at, type, actor, decisionId, source: 'replayed-receipt', network: 'hedera:testnet',
    owner: RECORDED_OWNER, vault: null, payload, ...extra };
}

function replayEvents() {
  const events = [];
  const mainId = `hedera-decision-${decision.context.nonce}`;
  const approvalAt = isoFromTx('0.0.11720073@1796342999.177836069');
  const executionAt = isoFromTx(decision.txId);
  events.push(event(`${mainId}:proposal`, approvalAt, 'proposal', 'Analyst', mainId,
    { action: 'reduce-liquidity', task: 'Reduce the USDC/tSTOCK position by 60%', venue: 'SaucerSwap V2' },
    { txUrl: messageUrl(decision.topic, decision.sequences[0]) }));
  const { alternatives } = replayDecision(venueReplay, venueReplay.scenarios.find(({ id }) => id === 'weekend-shock'));
  for (const alternative of alternatives) {
    events.push(event(`${mainId}:score:${alternative.id}`, approvalAt, 'score', 'Quant engine', mainId,
      { action: alternative.id, score: `${formatUnits(alternative.versusHold, 6)} USDC vs hold` }, { source: 'decision-replay' }));
  }
  events.push(event(`${mainId}:risk`, approvalAt, 'risk.verdict', 'Risk Officer', mainId,
    { status: 'APPROVE', action: 'reduce-liquidity', reason: 'Owner-approved limits and token minima passed' },
    { txUrl: messageUrl(decision.topic, decision.sequences[1]) }));
  events.push(event(`${mainId}:receipt`, executionAt, 'execution.receipt', 'Executor', mainId,
    { status: 'SUCCESS', amount: '2.999999 USDC + 2.999999 tSTOCK', asset: 'LP proceeds' },
    { txUrl: decision.hashscan }));

  const vetoTopic = '0.0.11720942';
  events.push(event('size-limit:proposal', isoFromEpoch('1796343670.303608104'), 'proposal', 'Analyst', 'size-limit',
    { action: 'a 60% liquidity reduction' }, { txUrl: messageUrl(vetoTopic, 1) }));
  events.push(event('size-limit:veto', isoFromEpoch('1796343671.263694104'), 'risk.verdict', 'Risk Officer', 'size-limit',
    { status: 'VETO', action: 'the 60% reduction', reason: 'Mandate size limit' }, { txUrl: messageUrl(vetoTopic, 2) }));

  for (const [index, exit] of (depeg.exits ?? []).entries()) {
    const id = `depeg-${exit.plan?.nonce ?? index}`;
    const execution = exit.result ?? {};
    const receiptAt = isoFromEpoch(execution.timestamp);
    const removed = BigInt(exit.before ?? 0) - BigInt(execution.remaining ?? 0);
    events.push(event(`${id}:proposal`, isoFromTx(exit.analyst?.txId) ?? receiptAt,
      'proposal', 'Analyst', id, { action: 'reduce-liquidity', task: `Depeg replay at tick ${exit.tick}` },
      { txUrl: messageUrl(exit.plan.coordination.topic, exit.analyst.sequence) }));
    events.push(event(`${id}:risk`, isoFromTx(exit.risk?.txId) ?? receiptAt,
      'risk.verdict', 'Risk Officer', id, { status: 'APPROVE', action: 'reduce-liquidity', reason: 'Recorded mandate checks passed' },
      { txUrl: messageUrl(exit.plan.coordination.topic, exit.risk.sequence) }));
    events.push(event(`${id}:position`, receiptAt, 'position.changed', 'Executor', id,
      { removed: removed.toString(), venue: 'SaucerSwap V2', serial: depeg.position?.serial }, { txUrl: txUrl(execution.hash) }));
  }

  const hedgeId = 'spot-hedge-replay';
  const hedgeAt = isoFromTx(hedge.receipts?.swap);
  events.push(event(`${hedgeId}:hedge`, hedgeAt, 'hedge.updated', 'Quant engine', hedgeId,
    { beforePct: (Number(hedge.plan.decision.beforeBps) / 100).toFixed(2),
      afterPct: (Number(hedge.settled.markBaseBps) / 100).toFixed(2), unit: 'base exposure' },
    { txUrl: txUrl(hedge.settled.swapHash) }));

  const payment = signal.first?.payment;
  const paymentId = 'x402-signal-purchase';
  events.push(event(`${paymentId}:paid`, isoFromEpoch(payment?.timestamp?.split('.')[0]), 'payment.settled', 'Analyst', paymentId,
    { amount: (Number(payment?.amount ?? 0) / 100_000_000).toFixed(3), asset: 'HBAR', resource: 'Kraken USDC/USD reference' },
    { txUrl: txUrl(payment?.transaction) }));
  return dedupeActivity(events);
}

export async function GET(request) {
  const encoder = new TextEncoder();
  const url = new URL(request.url);
  const live = url.searchParams.get('mode') === 'live';
  const owner = url.searchParams.get('owner') || (live ? DEFAULT_HEDERA_OWNER : null);
  const vault = url.searchParams.get('vault') || (live ? DEFAULT_VAULT : null);
  if (live && (!/^0\.0\.\d+$/.test(owner ?? '') || !/^0\.0\.\d+$/.test(vault ?? ''))) {
    return Response.json({ error: 'Valid Hedera owner and vault IDs are required' }, { status: 400 });
  }
  const poll = live ? hederaActivity({ owner, vault }) : null;
  const events = live ? [] : replayEvents();
  const frames = events.flatMap((item) => {
    if (!['proposal', 'score', 'risk.verdict', 'execution.receipt', 'hedge.updated', 'payment.settled'].includes(item.type)) return [item];
    return [
      { ...item, id: item.id + ':start', type: 'agent.started', payload: { task: item.type, job: item.id } },
      item,
      { ...item, id: item.id + ':done', type: 'agent.completed', payload: { task: item.type, job: item.id } },
    ];
  });
  let playback;
  let keepAlive;
  let cancelled = false;
  const upstream = new AbortController();
  const sent = new Set();
  const clearTimers = () => {
    cancelled = true;
    upstream.abort();
    clearInterval(playback);
    clearTimeout(playback);
    clearInterval(keepAlive);
  };
  const body = new ReadableStream({
    start(controller) {
      const send = (name, value) => {
        if (name === 'market-event') {
          if (sent.has(value.id)) return;
          sent.add(value.id);
        }
        controller.enqueue(encoder.encode(`event: ${name}\ndata: ${JSON.stringify(value)}\n\n`));
      };
      if (poll) {
        let priorStatus;
        const tick = async () => {
          const { events: activity, producers, budget, observedAt } = await poll(upstream.signal);
          if (cancelled) return;
          const state = { source: 'hedera-mirror-node', producers, budget, owner, vault, network: 'hedera:testnet', observedAt };
          const status = JSON.stringify(state);
          if (status !== priorStatus) {
            send('stream-status', state);
            priorStatus = status;
          }
          for (const item of activity) send('market-event', item);
          playback = setTimeout(tick, 4000);
        };
        void tick();
      } else {
        send('stream-status', { source: 'replayed-receipts', owner: RECORDED_OWNER, network: 'hedera:testnet',
          producers: { analyst: 'receipt-only', riskOfficer: 'receipt-only', executor: 'receipt-only', x402: 'receipt-only', bridge: 'pending' } });
        let index = 0;
        playback = setInterval(() => {
          if (index >= frames.length) { clearInterval(playback); return; }
          send('market-event', frames[index++]);
        }, 300);
      }
      keepAlive = setInterval(() => controller.enqueue(encoder.encode(': keep-alive\n\n')), 15_000);
      request.signal.addEventListener('abort', () => {
        if (cancelled) return;
        clearTimers();
        try { controller.close(); } catch { /* already closed */ }
      }, { once: true });
    },
    cancel: clearTimers,
  });
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' } });
}
