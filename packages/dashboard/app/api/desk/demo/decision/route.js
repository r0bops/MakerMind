import { DEFAULT_HEDERA_OWNER } from '../../../../../lib/verified';
import { withWorkerActivity } from '../../../../../../decision/worker-activity.mjs';
import { buildLiveDecision, evaluateDecisionModels } from '../../../../../../decision/decision-models.mjs';
import { createDecisionRouteController } from '../../../../../../decision/decision-route-guard.mjs';
import { mergeRiskReview, reviewLiveDecision } from '../../../../../../decision/risk-officer-review.mjs';
import hederaDecision from '../../../../../../decision/fixtures/hedera-live-decision.json' with { type: 'json' };
import { readDemoPositionCached } from '../../../../../../decision/hedera-demo-position.mjs';
import { readRobinhoodQuote, validateQuoteSize } from '../../../../../../decision/robinhood-quote.mjs';
import { buildRwaCheck, readRobinhoodReference, rwaPolicyCases } from '../../../../../../decision/rwa-reference.mjs';
import { readTradingApiQuote, tradingQuoteGapBps, unavailableTradingQuote } from '../../../../../../decision/uniswap-trading-api.mjs';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store' };

async function build(size) {
  const [reference, quote, hedera, tradingApi] = await Promise.all([
    readRobinhoodReference().catch((error) => ({ status: 'unavailable', error: error.message, source: 'robinhood-rhq-tsla-usdg' })),
    readRobinhoodQuote({ size }).catch((error) => ({ status: 'unavailable', error: error.message, source: 'uniswap-v4-quote' })),
    readDemoPositionCached().catch((error) => ({ status: 'unavailable', error: error.message, positions: [] })),
    // Mainnet executable quote from the Uniswap Trading API. Shown beside the
    // decision as a cross-check; it does not change the decision inputs.
    readTradingApiQuote({ size }).catch(unavailableTradingQuote),
  ]);
  const rwa = buildRwaCheck({ reference, quote });
  const cases = reference?.mark ? rwaPolicyCases({ reference, quote }) : [];
  const base = buildLiveDecision({ reference, quote, rwa, hedera });
  const context = { owner: DEFAULT_HEDERA_OWNER, decisionId: base.record.decisionId };
  const models = await withWorkerActivity({ ...context, actor: 'Analyst', task: 'requesting candidate votes for TSLA/USDG',
    summarize: result => `${result.votes.length} valid votes · ${result.majorityChoice ?? 'no majority'}` },
    () => evaluateDecisionModels({ state: base.state, questions: base.questions }));
  const provisional = await withWorkerActivity({ ...context, actor: 'Quant engine', task: 'scoring TSLA/USDG alternatives against holding',
    summarize: result => `${result.candidates.length} alternatives · ${result.candidates.filter(candidate => candidate.eligible).length} eligible` },
    () => buildLiveDecision({ reference, quote, rwa, hedera, models }));
  // The separately prompted Risk Officer reviews the Analyst's exact selected
  // candidate and pinned inputs. A veto or escalation downgrades an actionable
  // proposal; a deterministic veto always remains in force.
  const riskReview = await withWorkerActivity({ ...context, actor: 'Risk Officer', task: 'reviewing the selected candidate and pinned market inputs',
    summarize: review => `Risk verdict · ${review.status}` },
    () => reviewLiveDecision({ record: provisional.record }));
  const risk = mergeRiskReview(provisional.risk, riskReview, provisional.record.selected);
  const decision = buildLiveDecision({ reference, quote, rwa, hedera, models, risk });
  return {
    status: rwa.status,
    rwa,
    cases,
    decision: decision.record,
    tradingApi: { ...tradingApi,
      gapBps: tradingQuoteGapBps({ quote: tradingApi, referencePriceBaseUnits: reference?.mark?.priceBaseUnits }) },
    riskReview,
    hedera,
    hederaDecision,
    evidence: {
      robinhoodMint: 'https://explorer.testnet.chain.robinhood.com/tx/0x11f1abd00e867df8a466d0bd165b7a3e4125ec3c49d21e492bbbff9b2f9f124a',
      robinhoodNft: 'https://explorer.testnet.chain.robinhood.com/token/0x58daec3116aae6d93017baaea7749052e8a04fa7/instance/1103185',
      robinhoodPool: 'https://explorer.testnet.chain.robinhood.com/address/0x8366a39cc670b4001a1121b8f6a443a643e40951',
      hederaVault: 'https://hashscan.io/testnet/contract/0.0.11721194',
      hederaPosition: hedera?.positions?.[0]?.transaction
        ? `https://hashscan.io/testnet/transaction/${hedera.positions[0].transaction}` : null,
      hederaTopic: 'https://hashscan.io/testnet/topic/0.0.11720113',
      hederaHcsProposal: 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/12',
      hederaHcsVerdict: 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/13',
      benchmark: 'https://github.com/r0bops/MakerMind/blob/develop/docs/evidence/decision-model-benchmark.json',
      riskOfficerVeto: 'https://github.com/r0bops/MakerMind/blob/develop/docs/evidence/risk-officer-veto-2026-12-05.json',
    },
  };
}

const controller = createDecisionRouteController({ build, ttlMs: 30_000,
  maxInferencePerMinute: 12, maxPerClientPerMinute: 4 });

export async function GET(request) {
  const requested = new URL(request.url).searchParams.get('size') ?? '0.001';
  let size;
  try {
    size = validateQuoteSize(requested).size;
  } catch (error) {
    return Response.json({ error: error.message }, { status: 400, headers });
  }
  const client = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') || 'anonymous';
  try {
    const result = await controller.get(size, { client });
    return Response.json({ ...result.body, refresh: {
      cached: result.cached, deduped: result.deduped, stale: Boolean(result.stale), limited: Boolean(result.limited) } },
    { headers });
  } catch (error) {
    return Response.json({ error: error.message, status: 'unavailable' },
      { status: error.status ?? 502, headers: error.status === 429 ? { ...headers, 'Retry-After': String(error.retryAfter ?? 30) } : headers });
  }
}
