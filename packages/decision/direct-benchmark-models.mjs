import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

export const DIRECT_ENDPOINTS = Object.freeze({
  openai: 'https://api.openai.com/v1/decisions',
  anthropic: 'https://api.anthropic.com/v1/messages',
});

export function directModels(env = process.env) {
  return [
    { id: 'openai-luna', label: 'GPT-6 Luna (OpenAI)', model: 'gpt-6-luna', provider: 'openai' },
    { id: 'claude-haiku', label: 'Claude Haiku', model: env.MAKERMIND_CLAUDE_HAIKU ?? 'claude-haiku-5-5', provider: 'anthropic' },
    { id: 'claude-sonnet', label: 'Claude Sonnet', model: env.MAKERMIND_CLAUDE_SONNET ?? 'claude-sonnet-5-5', provider: 'anthropic' },
  ];
}

export function directBenchmarkConfig() {
  let file = {};
  try { file = parseEnv(readFileSync(new URL('../../.env', import.meta.url), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const env = { ...file, ...process.env };
  return {
    models: directModels(env),
    keys: { openai: env.OPENAI_API_KEY, anthropic: env.ANTHROPIC_API_KEY },
    workspace: env.ANTHROPIC_WORKSPACE_ID,
  };
}

const validProbability = (value) => Number.isFinite(value) && value >= 0 && value <= 1;

async function requestDirect({ model, request, key, workspace, fetchImpl }) {
  const openai = model.provider === 'openai';
  const headers = openai ? { authorization: `Bearer ${key}` } : {
    'x-api-key': key, 'anthropic-version': '2023-06-01',
    ...(workspace ? { 'anthropic-workspace-id': workspace } : {}),
  };
  const start = Date.now();
  const response = await fetchImpl(DIRECT_ENDPOINTS[model.provider], { method: 'POST', redirect: 'error',
    signal: AbortSignal.timeout(30_000), headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(request) });
  const body = await response.json();
  if (!response.ok) {
    const workspaceRequired = !openai && String(body.error?.message).includes('anthropic-workspace-id');
    throw new Error(workspaceRequired ? 'Anthropic needs ANTHROPIC_WORKSPACE_ID or a workspace-scoped key' :
      `${model.label} returned HTTP ${response.status}`);
  }
  return { body, latencyMs: Date.now() - start };
}

export async function queryDirectBenchmarkModel({ model, state, questions, key, workspace, fetchImpl = fetch, maxTokens = 512 }) {
  if (!key) throw new Error(`${model.provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'} is missing`);
  const openai = model.provider === 'openai';
  const choices = Object.entries(questions.decision.criteria).map(([value, description]) => ({ value, description }));
  const schema = { type: 'object', properties: {
    choice: { type: 'string', enum: choices.map(({ value }) => value) },
    safe_to_execute: { type: 'boolean' },
  }, required: ['choice', 'safe_to_execute'], additionalProperties: false };
  const request = openai ? {
    model: model.model, input: state, questions: [
      { name: 'decision', type: 'choice', instructions: questions.decision.instructions, choices },
      { name: 'execute_now', type: 'predicate', instructions: questions.execute_now.instructions },
    ],
  } : {
    model: model.model, max_tokens: maxTokens,
    messages: [{ role: 'user', content: JSON.stringify({ state: JSON.parse(state),
      decision: { instructions: questions.decision.instructions, choices }, execute_now: questions.execute_now.instructions }) }],
    output_config: { format: { type: 'json_schema', schema } },
  };
  const { body, latencyMs } = await requestDirect({ model, request, key, workspace, fetchImpl });
  let choice;
  let confidence = null;
  let executeProbability;
  if (openai) {
    const selected = body.answers?.find(({ name }) => name === 'decision');
    const predicate = body.answers?.find(({ name }) => name === 'execute_now');
    if (selected?.type !== 'choice' || predicate?.type !== 'predicate' ||
      !validProbability(predicate.probability) || !validProbability(selected.confidence)) {
      throw new Error(`${model.label} returned an invalid decision or predicate`);
    }
    choice = selected.choice;
    confidence = selected.confidence;
    executeProbability = predicate.probability;
  } else {
    if (!['end_turn', 'stop_sequence'].includes(body.stop_reason)) throw new Error(`${model.label} did not complete the decision`);
    const parsed = JSON.parse(body.content?.find(({ type }) => type === 'text')?.text ?? 'null');
    if (typeof parsed?.safe_to_execute !== 'boolean') throw new Error(`${model.label} returned no execution verdict`);
    choice = parsed.choice;
    // The benchmark uses 0/1 for a categorical verdict and labels it separately from a probability.
    executeProbability = Number(parsed.safe_to_execute);
  }
  if (!choices.some(({ value }) => value === choice)) throw new Error(`${model.label} returned an unknown candidate`);
  if (typeof body.model !== 'string' || !body.model) throw new Error(`${model.label} returned no model ID`);
  return { ...model, model: body.model, choice, confidence, executeProbability,
    assessmentKind: openai ? 'probability-of-safe' : 'boolean-safe', latencyMs, usage: body.usage ?? null };
}

export async function evaluateDirectBenchmark({ state, questions, models, config }) {
  const answers = await Promise.allSettled(models.map((model) => queryDirectBenchmarkModel({
    model, state, questions, key: config.keys[model.provider], workspace: config.workspace,
  })));
  return {
    votes: answers.flatMap((answer) => answer.status === 'fulfilled' ? [answer.value] : []),
    failures: answers.flatMap((answer, index) => answer.status === 'rejected'
      ? [{ id: models[index].id, model: models[index].model, error: answer.reason.message }] : []),
    agreement: null, quorum: null, majorityChoice: null,
  };
}

// Keep the Risk Officer's three independent checks in addition to its verdict.
// Claude returns categorical booleans. The Decisions API returns probabilities.
export async function queryDirectBenchmarkRisk({ model, state, questions, key, workspace, fetchImpl = fetch, maxTokens = 1024 }) {
  if (!key) throw new Error('Missing benchmark provider key');
  const openai = model.provider === 'openai';
  const checks = ['evidence_match', 'execution_safe', 'policy_breach'];
  const choices = Object.entries(questions.verdict.criteria).map(([value, description]) => ({ value, description }));
  const fields = { verdict: { type: 'string', enum: choices.map(entry => entry.value) },
    ...Object.fromEntries(checks.map(name => [name, { type: 'boolean' }])) };
  const request = openai ? { model: model.model, input: state, questions: [
    { name: 'verdict', type: 'choice', instructions: questions.verdict.instructions, choices },
    ...checks.map(name => ({ name, type: 'predicate', instructions: questions[name].instructions })),
  ] } : { model: model.model, max_tokens: maxTokens,
    messages: [{ role: 'user', content: JSON.stringify({ state: JSON.parse(state), questions }) }],
    output_config: { format: { type: 'json_schema', schema: { type: 'object', properties: fields,
      required: Object.keys(fields), additionalProperties: false } } } };
  const { body, latencyMs } = await requestDirect({ model, request, key, workspace, fetchImpl });
  let verdict, values;
  if (openai) {
    verdict = body.answers?.find(a => a.name === 'verdict' && a.type === 'choice')?.choice;
    values = checks.map(name => body.answers?.find(a => a.name === name && a.type === 'predicate')?.probability);
  } else {
    if (!['end_turn', 'stop_sequence'].includes(body.stop_reason)) throw new Error('Claude risk answer incomplete');
    const answer = JSON.parse(body.content?.find(c => c.type === 'text')?.text ?? '{}');
    verdict = answer.verdict;
    values = checks.map(name => typeof answer[name] === 'boolean' ? Number(answer[name]) : null);
  }
  if (!fields.verdict.enum.includes(verdict) || !values.every(validProbability) || !body.model) {
    throw new Error('Invalid risk benchmark response');
  }
  return { ...model, model: body.model, verdict, evidenceMatch: values[0], executionSafe: values[1], policyBreach: values[2],
    latencyMs, usage: body.usage, assessmentKind: openai ? 'probability-of-safe' : 'boolean-safe' };
}
