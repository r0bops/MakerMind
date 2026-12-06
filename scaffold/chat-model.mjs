import { acceptsLocalRequestsWithoutKey } from './provider-catalog.mjs';

// The scaffold operates in advisory mode. Validate the model's closed set of answers
// before passing any response to the existing deterministic risk policy.
export async function queryChatModel({ model, key, state, questions, fetchImpl = fetch }) {
  if (!key && !acceptsLocalRequestsWithoutKey(model)) throw new Error('Missing provider key.');
  const risk = Boolean(questions.verdict);
  const choiceField = risk ? 'verdict' : 'choice';
  const choices = Object.keys((risk ? questions.verdict : questions.decision).criteria);
  const flags = risk ? ['evidence_match', 'execution_safe', 'policy_breach'] : ['safe_to_execute'];
  const format = { [choiceField]: choices, ...Object.fromEntries(flags.map(flag => [flag, 'boolean'])) };
  const instruction = 'Return only a JSON object following this field specification. Choose one listed value. ' + JSON.stringify(format);
  const user = { role: 'user', content: JSON.stringify({ state: JSON.parse(state), questions }) };
  const messagesApi = model.format === 'messages';
  const headers = { 'content-type': 'application/json' };
  if (messagesApi) headers['anthropic-version'] = '2023-06-01';
  if (key) {
    if (model.auth === 'x-api-key' || model.auth === 'api-key') headers[model.auth] = key;
    else headers.authorization = 'Bearer ' + key;
  }
  const payload = messagesApi ? { model: model.model, max_tokens: 1024, system: instruction, messages: [user] } :
    { model: model.model, messages: [{ role: 'system', content: instruction }, user] };
  const response = await fetchImpl(model.endpoint, { method: 'POST', redirect: 'error',
    signal: AbortSignal.timeout(30_000), headers, body: JSON.stringify(payload) });
  if (!response.ok) throw new Error('The configured provider rejected the request.');
  const body = await response.json();
  const reply = body.choices?.[0];
  const complete = messagesApi ? ['end_turn', 'stop_sequence'].includes(body.stop_reason) : reply?.finish_reason === 'stop';
  if (!complete) throw new Error('Incomplete model response.');
  const answer = JSON.parse(messagesApi ? body.content?.find(block => block.type === 'text')?.text : reply.message.content);
  if (!choices.includes(answer?.[choiceField]) || flags.some(flag => typeof answer[flag] !== 'boolean')) {
    throw new Error('Invalid model decision.');
  }
  return risk ? { ...model, verdict: answer.verdict, evidenceMatch: Number(answer.evidence_match),
    executionSafe: Number(answer.execution_safe), policyBreach: Number(answer.policy_breach) } :
    { ...model, choice: answer.choice, executeProbability: Number(answer.safe_to_execute) };
}
