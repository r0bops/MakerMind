// Recorded candles and synthetic fills. Only completed candles enter the decision state.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { historicalBacktest } from './historical-backtest.mjs';
import { loadRecordedMarkets } from './recorded-market.mjs';
import { snapshotAt, candidateMenu, fixedVeto } from './historical-model-inputs.mjs';
import { decisionQuestions, queryDecisionModel, DECISION_MODELS, loadOpenCodeKey } from './decision-models.mjs';
import { riskOfficerQuestions, queryRiskOfficer, deriveRiskVerdict } from './risk-officer-review.mjs';
import { directBenchmarkConfig, queryDirectBenchmarkModel, queryDirectBenchmarkRisk } from './direct-benchmark-models.mjs';
import { sha256 } from './trail.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const [dataFolder, out] = process.argv.slice(2);
if (!out || !dataFolder) throw new Error('Usage: node benchmark-role-replay.mjs <historical data folder> <results folder>');
mkdirSync(out, { recursive: true });
const schedule = JSON.parse(readFileSync(new URL('./fixtures/historical-agent-decisions.json', import.meta.url)));
const markets = loadRecordedMarkets(dataFolder);
const cfg = directBenchmarkConfig();
const goKey = loadOpenCodeKey();
const models = [...DECISION_MODELS, ...cfg.models.filter(m => m.provider === 'anthropic')];
const cache = new Map();
function infer(model, role, state, questions) {
  const key = sha256({ model: model.model, role, state, questions });
  if (!cache.has(key)) cache.set(key, (async () => {
    const claude = model.provider === 'anthropic';
    const args = { model, state: JSON.stringify(state), questions, key: cfg.keys.anthropic, workspace: cfg.workspace, apiKey: goKey };
    const query = role === 'Analyst' ? (claude ? queryDirectBenchmarkModel : queryDecisionModel) :
      (claude ? queryDirectBenchmarkRisk : queryRiskOfficer);
    for (let i = 0; i < 3; i++) {
      try {
        const result = await query(args);
        if (result.model !== model.model) throw new Error('Unexpected model ID');
        return { choice: role === 'Analyst' ? result.choice : deriveRiskVerdict({ state, answer: result }).status, inputDigest: key };
      } catch (e) {
        if (i === 2) return { choice: 'ESCALATE', inputDigest: key, error: String(e.message).slice(0, 160) };
        await delay(1200 * (i + 1));
      }
    }
  })());
  return cache.get(key);
}
async function replay(event, analyst, officer) {
  const market = markets[event.event];
  const recording = { event: event.event, settings: event.settings, actions: [], responseSource: 'Live inference on historical observations' };
  const trace = [];
  for (const { at } of event.actions) {
    const snapshot = snapshotAt(market, recording, Date.parse(at));
    const candidates = candidateMenu(event.settings, snapshot);
    const menu = Object.entries(candidates).map(([id, terms]) => ({ id, description: terms ? JSON.stringify(terms) : 'Keep the position.' }));
    const questions = decisionQuestions(menu);
    questions.decision.instructions = 'Select one candidate using only completed observations. Consider inventory, fee income versus LVR, imbalance and the cost of changing the LP. HOLD when you cannot justify a change. A recenter is prohibited during an imbalance warning or above the buy ceiling while minting is closed.';
    questions.execute_now.instructions = 'Would this snapshot support the selected behavior in the historical simulator?';
    const state = { snapshot, candidates };
    const proposal = await infer(analyst, 'Analyst', state, questions);
    const terms = candidates[proposal.choice];
    const veto = fixedVeto(snapshot, terms);
    const id = event.event + '/' + at;
    let review = null;
    if (terms && !veto && officer) {
      const riskState = { kind: 'historical simulated proposal', candidate: { id: proposal.choice, terms }, evidence: { snapshot }, candidates };
      const q = riskOfficerQuestions(riskState);
      q.verdict.instructions = 'Assess the exact proposed simulated action. Veto an unsupported trade, a sale without idle base, or recenter above the closed mint ceiling. Approve a justified reduction, hedge or recenter. Escalate if evidence is insufficient.';
      q.evidence_match.instructions = 'Do the proposed terms match the snapshot assets, range, and available inventory?';
      q.execution_safe.instructions = 'Could the simulator attempt the proposed action under these market conditions and guardrails?';
      q.policy_breach.instructions = 'Does the exact proposal violate a stated price, imbalance, size or freshness limit?';
      review = await infer(officer, 'Risk Officer', riskState, q);
    }
    trace.push({ at, proposal, review, fixedVeto: veto });
    if (terms) recording.actions.push({ at, analyst: { id, terms, reason: proposal.choice,
      guard: terms.type === 'HEDGE' ? { minFill: snapshot.mark * 0.997 } : {} },
      risk: { proposal: id, verdict: veto || (review && review.choice !== 'APPROVE') ? 'VETO' : 'APPROVE',
        reason: veto || review?.choice || 'Deterministic policy passed' } });
  }
  const result = historicalBacktest(market, recording);
  return { event: event.event, analyst: analyst.id, riskOfficer: officer?.id ?? 'rules-only',
    trace, events: result.events, strategies: result.strategies };
}
// First isolate selectors using shared hard gates. Then hold Jev fixed and change the reviewer.
const pairs = [...models.map(m => [m, null]), ...models.map(m => [models[0], m])];
const results = [];
for (const event of schedule) {
  const group = await Promise.all(pairs.map(([analyst, officer]) => replay(event, analyst, officer)));
  results.push(...group);
  writeFileSync(join(out, 'role-replay.json'), JSON.stringify(results, null, 2));
  console.log(event.event, group.length, 'completed portfolios');
}
