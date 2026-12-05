import { buildLiveDecision, evaluateDecisionModels } from '../../../../../../decision/decision-models.mjs';
import hederaDecision from '../../../../../../decision/fixtures/hedera-live-decision.json' with { type: 'json' };
import { readDemoPositionCached } from '../../../../../../decision/hedera-demo-position.mjs';
import { readRobinhoodQuote } from '../../../../../../decision/robinhood-quote.mjs';
import { buildRwaCheck, readRobinhoodReference, rwaPolicyCases } from '../../../../../../decision/rwa-reference.mjs';
import { readTradingApiQuote, tradingQuoteGapBps, unavailableTradingQuote } from '../../../../../../decision/uniswap-trading-api.mjs';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store' };
let cached;
let expires = 0;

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
  const models = await evaluateDecisionModels({ state: base.state, questions: base.questions });
  const decision = buildLiveDecision({ reference, quote, rwa, hedera, models });
  return {
    status: rwa.status,
    rwa,
    cases,
    decision: decision.record,
    tradingApi: { ...tradingApi,
      gapBps: tradingQuoteGapBps({ quote: tradingApi, referencePriceBaseUnits: reference?.mark?.priceBaseUnits }) },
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
      benchmark: 'https://github.com/r0bops/MakerMind/blob/main/docs/evidence/decision-model-benchmark.json',
    },
  };
}

export async function GET(request) {
  const size = new URL(request.url).searchParams.get('size') ?? '0.001';
  if (!/^\d+(?:\.\d+)?$/.test(size) || Number(size) <= 0) {
    return Response.json({ error: 'Use a positive quote size.' }, { status: 400, headers });
  }
  try {
    if (!cached || cached.size !== size || Date.now() >= expires) {
      cached = { size, body: await build(size) };
      expires = Date.now() + 30_000;
    }
    return Response.json(cached.body, { headers });
  } catch (error) {
    return Response.json({ error: error.message, status: 'unavailable' }, { status: 502, headers });
  }
}
