import { DECISION_MODELS, decisionQuestions, queryDecisionModel } from '../packages/decision/decision-models.mjs';
import { deriveRiskVerdict, queryRiskOfficer, riskOfficerQuestions } from '../packages/decision/risk-officer-review.mjs';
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
  try {
    const vote = await queryDecisionModel({ model: DECISION_MODELS.find(model => model.id === 'jev'),
      apiKey: process.env.OPENCODE_API_KEY, questions, state: JSON.stringify({ ...evidence(context), positionCheck: check.reason }) });
    return { action: vote.choice, reason: vote.label + ' selected ' + vote.choice + '. ' + check.reason };
  } catch {
    return { action: 'ESCALATE', reason: 'Jev did not return a valid decision. Check the project’s OPENCODE_API_KEY and provider status.' };
  }
}

export async function review(context) {
  const state = { ...evidence(context), candidate: { id: context.proposal.action }, proposal: context.proposal };
  const questions = riskOfficerQuestions(state);
  questions.evidence_match.instructions = 'Does the public account and custody evidence support this exact advisory proposal?';
  questions.execution_safe.instructions = 'Is this proposed read-only response appropriate under the configured balance reserve? No trade is authorized.';
  try {
    const answer = await queryRiskOfficer({ state: JSON.stringify(state), questions, apiKey: process.env.OPENCODE_API_KEY });
    const { status, reason } = deriveRiskVerdict({ state, answer });
    return { verdict: status === 'APPROVE' ? 'PASS' : status, reason };
  } catch {
    return { verdict: 'ESCALATE', reason: 'Gemini did not return a valid review. Check the project’s OPENCODE_API_KEY and provider status.' };
  }
}
