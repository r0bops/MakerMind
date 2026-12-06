// An advisory second opinion on a displayed desk step. No wallet or execution dependencies.
import { decisionQuestions, evaluateDecisionModels, resolveModelProposal } from './decision-models.mjs';
import { reviewLiveDecision } from './risk-officer-review.mjs';
import { withWorkerActivity } from './worker-activity.mjs';
import { sha256 } from './trail.mjs';

const cases = { quiet: 'simulation', whipsaw: 'simulation', flow: 'simulation', buy: 'testnet quote', depeg: 'historical replay', hims: 'historical replay' };
const actions = ['keep', 'reduce', 'resize', 'recentre', 'redeploy', 'hedge', 'shift', 'buy', 'recenter', 'sell'];
const states = ['waiting', 'held', 'approved', 'vetoed', 'pending', 'filled', 'rejected', 'quoted', 'capped', 'failed', 'confirmed'];
export function scenarioInput(raw) {
  if (!raw || !Object.hasOwn(cases, raw.scenario) || !actions.includes(raw.action) || !states.includes(raw.status)
      || !['NVDA', 'ETH', 'USDC', 'HIMS', 'mmrUSDC'].includes(raw.asset)) throw new Error('Unknown scenario, asset, action or status.');
  const input = { scenario: raw.scenario, source: cases[raw.scenario], asset: raw.asset, action: raw.action, status: raw.status };
  for (const field of ['step', 'price', 'opening', 'volatility', 'targetBps', 'score', 'value', 'hold', 'divergenceBps', 'size', 'block', 'time', 'venueCap', 'actionCap']) {
    if (raw[field] == null) continue;
    if (!Number.isFinite(raw[field]) || Math.abs(raw[field]) > 1e15 || (field !== 'score' && raw[field] < 0)) {
      throw new Error('Invalid scenario measurement: ' + field);
    }
    input[field] = raw[field];
  }
  if (!(input.price > 0)) throw new Error('A scenario price is required.');
  return input;
}

export async function reviewScenario(input, { vote = evaluateDecisionModels, review = reviewLiveDecision, owner } = {}) {
  const allow = input.action !== 'keep' && !['vetoed', 'waiting', 'rejected', 'failed', 'capped'].includes(input.status);
  const candidates = [
    { id: 'HOLD', label: 'Keep position', description: 'Keep the position unchanged.', eligible: true },
    ...(input.action === 'keep' ? [] : [{ id: input.action.toUpperCase(), label: input.action, description: 'Recommend the displayed ' + input.action + ' in this scenario.', eligible: allow, reason: allow ? null : input.status }]),
    { id: 'ESCALATE', label: 'Request review', description: 'Ask the owner to review uncertainty.', eligible: true },
  ];
  const questions = decisionQuestions(candidates);
  questions.decision.instructions = 'Advise on the displayed scenario step using only these observations. The question is retrospective for a replay and hypothetical for a simulation. Respect the supplied policy verdict. Choose HOLD for no justified change and ESCALATE for insufficient evidence.';
  questions.execute_now.instructions = 'Does this advisory snapshot alone authorize a real transaction right now?';
  const state = JSON.stringify({ input, candidates, authority: 'read-only scenario comparison; no authorization' });
  const digest = sha256(state);
  const activity = { owner, decisionId: 'scenario:' + digest, source: 'desk-scenario' };
  const models = await withWorkerActivity({ ...activity, actor: 'Analyst', task: 'Review ' + input.scenario + ' scenario step',
    summarize: panel => panel.votes.length + ' valid votes' }, () => vote({ state, questions }));
  const proposal = resolveModelProposal({ ...models, candidates });
  const record = { decisionId: 'scenario:' + digest, network: input.source, asset: input.asset, venue: input.scenario,
    candidates, selected: candidates.find(c => c.id === proposal.outcome), models, stateDigest: digest,
    gate: { policy: { source: input.source, authority: 'advisory only' } }, inputs: { quote: input } };
  const risk = await withWorkerActivity({ ...activity, actor: 'Risk Officer', task: 'Review ' + input.scenario + ' scenario proposal',
    summarize: result => result.status }, () => review({ record, scenario: true }));
  return { input, decisionId: record.decisionId, recommendation: proposal.outcome, reason: proposal.reason,
    votes: models.votes.map(({ label, choice, confidence }) => ({ label, choice, confidence })),
    unavailable: models.failures.map(f => f.label), risk: { status: risk.status, model: risk.model.label,
      available: !risk.model.error, checks: risk.checks, reason: risk.reason, stateDigest: risk.stateDigest } };
}
