import { queryChatModel } from './chat-model.mjs';
import { decisionQuestions, queryDecisionModel } from '../packages/decision/decision-models.mjs';
import { deriveRiskVerdict, queryRiskOfficer, riskOfficerQuestions } from '../packages/decision/risk-officer-review.mjs';
import { queryDirectBenchmarkModel, queryDirectBenchmarkRisk } from '../packages/decision/direct-benchmark-models.mjs';
import { roleKey, findModel, providerKeys } from './model-providers.mjs';
import { propose as checkPosition } from './example-agent.mjs';

function evidence({ network, owner, agent, desk }) {
  return { network, owner, agent, reserveHbar: desk.reserveHbar, custodyAccount: desk.custodyAccount || owner.accountId };
}

export async function queryRole(role, model, state, questions, browserDirectory) {
  const key = roleKey(await providerKeys(browserDirectory), model, role);
  if (model.chat) return queryChatModel({ model, key, state, questions });
  if (model.provider === 'opencode') {
    const query = role === 'analyst' ? queryDecisionModel : queryRiskOfficer;
    return query({ model, apiKey: key, state, questions });
  }
  const query = role === 'analyst' ? queryDirectBenchmarkModel : queryDirectBenchmarkRisk;
  return query({ model, key, state, questions, workspace: process.env.ANTHROPIC_WORKSPACE_ID });
}

export async function propose(context) {
  const check = await checkPosition(context);
  const questions = decisionQuestions([
    { id: 'HOLD', description: 'Continue observation without changing liquidity.' },
    { id: 'ESCALATE', description: 'Request operator review of the account or position data.' },
  ]);
  questions.decision.instructions = 'Review this read-only LP setup. Choose HOLD for observation or ESCALATE when an operator should investigate. No executable price quote is provided.';
  let model;
  try {
    model = findModel(context.desk.analystModel ?? 'jev', context.desk.analystConnection);
    const state = JSON.stringify({ ...evidence(context), positionCheck: check.reason });
    const vote = await queryRole('analyst', model, state, questions);
    return { action: vote.choice, reason: vote.label + ' selected ' + vote.choice + '. ' + check.reason };
  } catch {
    return { action: 'ESCALATE', reason: (model?.label ?? 'The selected model') + ' could not return a valid decision. Check the provider key and model access.' };
  }
}

export async function review(context) {
  const state = { ...evidence(context), candidate: { id: context.proposal.action }, proposal: context.proposal };
  const questions = riskOfficerQuestions(state);
  questions.evidence_match.instructions = 'Does the public account and custody evidence support this exact advisory proposal?';
  questions.execution_safe.instructions = 'Is this proposed read-only response appropriate under the configured balance reserve? No trade is authorized.';
  let model;
  try {
    model = findModel(context.desk.riskModel ?? 'gemini', context.desk.riskConnection);
    const answer = await queryRole('risk', model, JSON.stringify(state), questions);
    const { status, reason } = deriveRiskVerdict({ state, answer });
    return { verdict: status === 'APPROVE' ? 'PASS' : status, reason };
  } catch {
    return { verdict: 'ESCALATE', reason: (model?.label ?? 'The selected model') + ' could not return a valid review. Check the provider key and model access.' };
  }
}
