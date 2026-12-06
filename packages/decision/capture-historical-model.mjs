import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { historicalBacktest } from './historical-backtest.mjs';
import { snapshotAt, candidateMenu, fixedVeto } from './historical-model-inputs.mjs';
import { loadRecordedMarkets } from './recorded-market.mjs';
import { withWorkerActivity } from './worker-activity.mjs';

const analystPrompt = `You are MakerMind's Analyst for an offline LP replay. Select one listed candidate ID using only this snapshot. Prefer reducing LP exposure when a leading imbalance or an adverse fee/LVR ratio makes it unattractive. A spot hedge can sell only idle base inventory. Consider fees, inventory and price before proposing a recenter. HOLD when the evidence is inconclusive or you cannot improve on holding. State one reason grounded in the snapshot.`;
const riskPrompt = `You are MakerMind's Risk Officer for an offline LP replay. Judge the Analyst's exact candidate independently using only this snapshot. APPROVE a HOLD, or an action justified by observed risk and allowed by the mandate. VETO a recenter with an active imbalance warning or above the buy ceiling while minting is closed. VETO an unnecessary trade, a sale with no idle base, or a new risk action with a stale reference. State one reason grounded in the snapshot.`;
const sampling = { temperature: 0, seed: 42, max_tokens: 220 };
const schedule = JSON.parse(readFileSync(new URL('./fixtures/historical-agent-decisions.json', import.meta.url), 'utf8'));

async function fetchJson(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(90_000), redirect: 'error' });
  if (!response.ok) throw new Error(`${url.pathname} returned HTTP ${response.status}`);
  return response.json();
}

async function ask(endpoint, model, system, input, field, allowed) {
  const schema = { type: 'object', additionalProperties: false, required: [field, 'reason'], properties: {
    [field]: { type: 'string', enum: allowed }, reason: { type: 'string' },
  } };
  const answer = await fetchJson(new URL('/v1/chat/completions', endpoint), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      model, ...sampling, messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(input) }],
      response_format: { type: 'json_schema', json_schema: { name: 'decision', strict: true, schema } },
    }),
  });
  const choice = answer.choices?.[0];
  if (answer.model !== model || choice?.finish_reason !== 'stop' || typeof choice.message?.content !== 'string') {
    throw new Error('Model returned an incomplete or unexpected completion');
  }
  const raw = choice.message.content;
  const parsed = JSON.parse(raw);
  if (!allowed.includes(parsed[field]) || typeof parsed.reason !== 'string' || !parsed.reason.trim()) {
    throw new Error('Model returned a decision outside the kernel menu');
  }
  return { raw, parsed };
}

async function capture(endpoint, markets) {
  const { data } = await fetchJson(new URL('/v1/models', endpoint));
  const model = data?.[0]?.id;
  if (!model || data.length !== 1) throw new Error('Load one model on the local inference server');
  const recordings = [];
  const checkpoints = [];
  for (const { event, settings, actions } of schedule) {
    const recording = { event, settings, responseSource: `Recorded local model completions (${model})`, actions: [] };
    const market = markets[event];
    for (const { at } of actions) {
      const id = `${event}/${at}`;
      const source = 'local-model-replay';
      const snapshot = await withWorkerActivity({ actor: 'Quant engine', decisionId: id, source, task: 'calculating the market snapshot' },
        () => snapshotAt(market, recording, Date.parse(at)));
      const candidates = candidateMenu(settings, snapshot);
      const analysis = await withWorkerActivity({ actor: 'Analyst', decisionId: id, source, task: 'evaluating candidates' },
        () => ask(endpoint, model, analystPrompt, { snapshot, candidates }, 'candidate', Object.keys(candidates)));
      const terms = candidates[analysis.parsed.candidate];
      const assessment = await withWorkerActivity({ actor: 'Risk Officer', decisionId: id, source, task: 'reviewing the proposal' },
        () => ask(endpoint, model, riskPrompt, { snapshot, proposal: analysis.parsed, terms }, 'verdict', ['APPROVE', 'VETO']));
      const veto = fixedVeto(snapshot, terms);
      checkpoints.push({ event, at, snapshot, candidates, analystResponse: analysis.raw, riskResponse: assessment.raw, policyVeto: veto });
      if (terms) {
        const guard = terms.type === 'HEDGE' ? { minFill: snapshot.mark * 0.997 } : {};
        recording.actions.push({ at, analyst: { id, terms, guard, reason: analysis.parsed.reason },
          risk: { proposal: id, verdict: veto ? 'VETO' : assessment.parsed.verdict, reason: veto ?? assessment.parsed.reason } });
      }
      console.error(`${event} ${at} ${analysis.parsed.candidate} ${veto ?? assessment.parsed.verdict}`);
    }
    // Check the captured decisions with the same simulation used for the authored fixture.
    historicalBacktest(market, recording);
    recordings.push(recording);
  }
  return { model, sampling, prompts: { analyst: analystPrompt, risk: riskPrompt }, checkpoints, recordings };
}

const [, , dataFolder, output, server = 'http://127.0.0.1:9931'] = process.argv;
const endpoint = URL.parse(server);
if (!dataFolder || !output || endpoint?.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || existsSync(output)) {
  throw new Error('Use capture-historical-model.mjs <data folder> <new recording.json> [http://127.0.0.1:port]');
}
const result = await capture(endpoint, loadRecordedMarkets(dataFolder));
writeFileSync(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
