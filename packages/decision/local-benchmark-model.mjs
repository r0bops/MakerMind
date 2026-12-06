// The local reference model uses the same typed instructions. Boolean predicates
// represent categorical answers, so a 1 is not a calibrated confidence score.
export async function queryLocalBenchmark({ model, role, state, questions }) {
  const risk = role === 'Risk Officer';
  const choiceKey = risk ? 'verdict' : 'decision';
  const question = questions[choiceKey];
  const checks = risk ? ['evidence_match', 'execution_safe', 'policy_breach'] : ['execute_now'];
  const properties = { [choiceKey]: { type: 'string', enum: Object.keys(question.criteria) },
    ...Object.fromEntries(checks.map(id => [id, { type: 'boolean' }])) };
  const start = Date.now();
  const response = await fetch('http://127.0.0.1:9931/v1/chat/completions', { method: 'POST',
    headers: { 'content-type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(45_000),
    body: JSON.stringify({ model: model.model, temperature: 0, seed: 42, max_tokens: 512,
      chat_template_kwargs: { enable_thinking: false },
      messages: [{ role: 'user', content: JSON.stringify({ state: JSON.parse(state), questions }) }],
      response_format: { type: 'json_schema', json_schema: { name: 'role_review', strict: true,
        schema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false } } } }) });
  if (!response.ok) throw new Error('Local model HTTP ' + response.status);
  const body = await response.json();
  const item = body.choices?.[0];
  if (item?.finish_reason !== 'stop' || body.model !== model.model) throw new Error('Incomplete local model answer');
  const answer = JSON.parse(item.message.content);
  if (!Object.hasOwn(question.criteria, answer[choiceKey]) || checks.some(id => typeof answer[id] !== 'boolean')) throw new Error('Invalid local answer');
  const common = { model: body.model, latencyMs: Date.now() - start,
    usage: { input_tokens: body.usage?.prompt_tokens, output_tokens: body.usage?.completion_tokens } };
  return risk ? { ...common, verdict: answer.verdict, executionSafe: Number(answer.execution_safe),
    evidenceMatch: Number(answer.evidence_match), policyBreach: Number(answer.policy_breach) } :
    { ...common, choice: answer.decision, executeProbability: Number(answer.execute_now) };
}
