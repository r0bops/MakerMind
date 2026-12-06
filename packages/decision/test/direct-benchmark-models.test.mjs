import assert from 'node:assert/strict';
import { test } from 'node:test';
import { queryDirectBenchmarkModel } from '../direct-benchmark-models.mjs';

const questions = {
  decision: { instructions: 'Choose a supported candidate.', criteria: { HOLD: 'Hold.', REDUCE: 'Reduce.' } },
  execute_now: { instructions: 'Is it safe to execute now?' },
};
const state = '{"reference":"stale"}';

test('OpenAI Decisions keeps an unsafe predicate distinct from the candidate choice', async () => {
  const vote = await queryDirectBenchmarkModel({ model: { provider: 'openai', model: 'gpt-6-luna' }, state, questions, key: 'fixture',
    fetchImpl: async (url, options) => {
      assert.match(url, /api\.openai\.com\/v1\/decisions$/);
      assert.equal(JSON.parse(options.body).questions[1].type, 'predicate');
      return Response.json({ model: 'gpt-6-luna', answers: [
        { name: 'execute_now', type: 'predicate', probability: 0.125 },
        { name: 'decision', type: 'choice', choice: 'HOLD', confidence: 0.9 },
      ] });
    },
  });
  assert.equal(vote.choice, 'HOLD');
  assert.equal(vote.executeProbability, 0.125);
  assert.equal(vote.assessmentKind, 'probability-of-safe');
});

test('Claude receives an enumerated output schema and a workspace header when configured', async () => {
  const vote = await queryDirectBenchmarkModel({ model: { provider: 'anthropic', model: 'claude-haiku-5-5' },
    state, questions, key: 'fixture', workspace: 'fixture-workspace',
    fetchImpl: async (url, options) => {
      assert.match(url, /api\.anthropic\.com\/v1\/messages$/);
      assert.equal(options.headers['anthropic-workspace-id'], 'fixture-workspace');
      assert.deepEqual(JSON.parse(options.body).output_config.format.schema.properties.choice.enum, ['HOLD', 'REDUCE']);
      return Response.json({ model: 'claude-haiku-5-5', stop_reason: 'end_turn', content: [
        { type: 'text', text: JSON.stringify({ choice: 'HOLD', safe_to_execute: false }) },
      ] });
    },
  });
  assert.equal(vote.choice, 'HOLD');
  assert.equal(vote.executeProbability, 0);
  assert.equal(vote.assessmentKind, 'boolean-safe');
});

test('risk benchmarking keeps the Claude verdict separate from its three categorical checks', async () => {
  const { queryDirectBenchmarkRisk } = await import('../direct-benchmark-models.mjs');
  const { riskOfficerQuestions, deriveRiskVerdict } = await import('../risk-officer-review.mjs');
  const riskState = { candidate: { id: 'REDUCE' }, evidence: {} };
  const call = safe => queryDirectBenchmarkRisk({ model: { provider: 'anthropic', model: 'fixture' },
    state: JSON.stringify(riskState), questions: riskOfficerQuestions(riskState), key: 'fixture',
    fetchImpl: async (_, options) => {
      const req = JSON.parse(options.body);
      assert.deepEqual(req.output_config.format.schema.required, ['verdict', 'evidence_match', 'execution_safe', 'policy_breach']);
      return Response.json({ model: 'fixture', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({
        verdict: 'APPROVE', evidence_match: true, execution_safe: safe, policy_breach: false }) }] });
    } });
  const warned = await call(false);
  assert.equal(warned.verdict, 'APPROVE');
  assert.equal(deriveRiskVerdict({ state: riskState, answer: warned }).status, 'ESCALATE');
  await assert.rejects(call('false'), /Invalid risk benchmark response/);
});
