import { DEFAULT_HEDERA_OWNER } from '../../../../lib/verified';
import { createDecisionRouteController } from '../../../../../decision/decision-route-guard.mjs';
import { reviewScenario, scenarioInput } from '../../../../../decision/scenario-review.mjs';

const controller = createDecisionRouteController({ build: key => reviewScenario(JSON.parse(key), { owner: DEFAULT_HEDERA_OWNER }), ttlMs: 60_000,
  maxPerClientPerMinute: 8, maxInferencePerMinute: 12, maxCacheEntries: 80 });

export async function POST(request) {
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin && origin !== 'https://' + request.headers.get('host') && origin !== 'http://' + request.headers.get('host')) {
    return Response.json({ error: 'Open the review from the desk.' }, { status: 403 });
  }
  // Only the bounded query is accepted, with no arbitrary text entering the prompt.
  const encoded = url.searchParams.get('step');
  let input;
  try {
    if (!encoded || encoded.length > 1400) throw new Error('Invalid scenario step.');
    input = scenarioInput(JSON.parse(encoded));
  } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
  try {
    const client = request.headers.get('x-real-ip') || request.headers.get('x-forwarded-for')?.split(',')[0] || 'anonymous';
    const { body, cached } = await controller.get(JSON.stringify(input), { client });
    return Response.json({ ...body, cached }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return Response.json({ error: error.status === 429 ? 'Review limit reached. Try again in a minute.' : 'Model review unavailable.' }, { status: error.status || 502 });
  }
}
