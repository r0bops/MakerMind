import { decisionQuestions, queryDecisionModel } from '../packages/decision/decision-models.mjs';
import { deriveRiskVerdict, queryRiskOfficer, riskOfficerQuestions } from '../packages/decision/risk-officer-review.mjs';
import { queryDirectBenchmarkModel, queryDirectBenchmarkRisk } from '../packages/decision/direct-benchmark-models.mjs';
import { findModel, providerKeys } from './model-providers.mjs';
import { propose as checkPosition } from './example-agent.mjs';

function evidence({ network, owner, agent, desk }) {
  return { network, owner, agent, reserveHbar: desk.reserveHbar, custodyAccount: desk.custodyAccount || owner.accountId };
}

export async function propose(context) {
  const check = await checkPosition(context);
  const questions = decisionQuestions([
    { id: 'HOLD', description: 'Continue observation without changing liquidity.' },
    { id: 'ESCALATE', description: 'Request operator review of the account or position data.' },
  ]);
  questions.decision.instructions = 'Review this read-only LP setup. Choose HOLD for observation or ESCALATE when an operator should investigate. No executable price quote is provided.';
  const model = findModel(context.desk.analystModel ?? 'jev');
  try {
    const key = (await providerKeys())[model.provider];
    const state = JSON.stringify({ ...evidence(context), positionCheck: check.reason });
    const vote = model.provider === 'opencode'
      ? await queryDecisionModel({ model, apiKey: key, questions, state })
      : await queryDirectBenchmarkModel({ model, key, questions, state, workspace: process.env.ANTHROPIC_WORKSPACE_ID });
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
  const model = findModel(context.desk.riskModel ?? 'gemini');
  try {
    const key = (await providerKeys())[model.provider];
    const input = JSON.stringify(state);
    const answer = model.provider === 'opencode'
      ? await queryRiskOfficer({ model, state: input, questions, apiKey: key })
      : await queryDirectBenchmarkRisk({ model, state: input, questions, key, workspace: process.env.ANTHROPIC_WORKSPACE_ID });
    const { status, reason } = deriveRiskVerdict({ state, answer });
    return { verdict: status === 'APPROVE' ? 'PASS' : status, reason };
  } catch {
    return { verdict: 'ESCALATE', reason: (model?.label ?? 'The selected model') + ' could not return a valid review. Check the provider key and model access.' };
  }
}
