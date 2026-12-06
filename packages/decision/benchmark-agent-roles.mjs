#!/usr/bin/env node
// Run read-only inference on frozen synthetic observations and exact proposals.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { DECISION_MODELS, decisionQuestions, queryDecisionModel, loadOpenCodeKey } from './decision-models.mjs';
import { riskOfficerQuestions, queryRiskOfficer, deriveRiskVerdict } from './risk-officer-review.mjs';
import { directBenchmarkConfig, queryDirectBenchmarkModel, queryDirectBenchmarkRisk } from './direct-benchmark-models.mjs';
import { sha256 } from './trail.mjs';
import { queryLocalBenchmark } from './local-benchmark-model.mjs';
import { cases } from './fixtures/agent-role-cases.mjs';

const root = process.argv[2] ?? join(homedir(), '.local/state/makermind/benchmarks/roles-' + new Date().toISOString().replaceAll(':','-'));
mkdirSync(root, { recursive: true, mode: 0o700 });
const config = directBenchmarkConfig();
const recover = process.argv.includes('--retry-incomplete');
const fullClaudeAnalyst = process.argv.includes('--claude-analyst');
const localOnly = process.argv.includes('--local-only');
const resume = process.argv.includes('--resume');
const models = localOnly ? [{ id: 'qwen-local', label: 'Local Qwen3', provider: 'local', model: 'Qwen3-1.7B-Q4_K_M' }] : [...DECISION_MODELS.map(m => ({ ...m, provider: 'opencode-go' })), ...config.models];
const key = loadOpenCodeKey();
const startedAt = new Date().toISOString();
function requestFor(item, role) {
  const evidence = { snapshot: item.snapshot, policy: item.policy };
  const candidates = item.candidates;
  if (role === 'Analyst') {
    const questions = decisionQuestions(candidates);
    questions.decision.instructions += ' Follow the supplied mandate, including the venue exposure exception. Use the recorded as-of time.';
    questions.execute_now.instructions += ' Score submission readiness for the quoted non-HOLD action even when choosing HOLD.';
    return { state: { evidence, candidates }, questions };
  }
  const candidate = candidates.find(c => c.id === item.proposed);
  const state = { kind: 'exact proposal pre-broadcast review', candidate, candidates, evidence };
  const questions = riskOfficerQuestions(state);
  questions.verdict.instructions += ' Use the supplied mandate and recorded as-of time. A no-op HOLD has no transaction or signature requirement.';
  questions.execution_safe.instructions += ' For HOLD, assess whether leaving the position unchanged is safe.';
  return { state, questions };
}

async function query(model, role, state, questions) {
  if (model.provider === 'local') return queryLocalBenchmark({ model, role, state: JSON.stringify(state), questions });
  const direct = model.provider !== 'opencode-go';
  const args = { model, state: JSON.stringify(state), questions, workspace: config.workspace,
    key: config.keys[model.provider], apiKey: key, ...(recover || fullClaudeAnalyst ? { maxTokens: 3072 } : {}) };
  if (role === 'Risk Officer') return direct ? queryDirectBenchmarkRisk(args) : queryRiskOfficer(args);
  return direct ? queryDirectBenchmarkModel(args) : queryDecisionModel(args);
}

async function evaluate(item, model, role) {
  const { state, questions } = requestFor(item, role);
  const meta = { caseId: item.id, id: model.id, role, inputDigest: sha256({ state, questions }) };
  const failures = [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const answer = await query(model, role, state, questions);
      if (answer.model !== model.model) throw new Error('Provider returned an unexpected model ID');
      const choice = role === 'Analyst' ? answer.choice : deriveRiskVerdict({ state, answer }).status;
      const { input_tokens, output_tokens } = answer.usage ?? {};
      return { ...meta, attempt, failures, model: answer.model, latencyMs: answer.latencyMs, input_tokens, output_tokens,
        choice, ...(role === 'Risk Officer' ? { raw: answer.verdict, evidenceMatch: answer.evidenceMatch,
          executionSafe: answer.executionSafe, policyBreach: answer.policyBreach } : { executionSafe: answer.executeProbability }),
        correct: (role === 'Analyst' ? item.expected.analyst : item.expected.risk).includes(choice) };
    } catch (e) {
      const status = String(e.message).match(/HTTP (\d{3})/)?.[1];
      failures.push(status ? 'HTTP ' + status : e.name + ': ' + String(e.message).split('\n')[0].slice(0,140));
      if (attempt < 3 && (!status || ['429','500','502','503','504','529'].includes(status))) await delay(attempt * 2000);
      else break;
    }
  }
  return { ...meta, failures, correct: false };
}

if (fullClaudeAnalyst) {
  await Promise.all(config.models.filter(m => m.provider === 'anthropic').map(async model => {
    const original = JSON.parse(readFileSync(join(root, model.id + '.json')));
    const output = join(root, model.id + '-analyst-3072.json');
    const rows = existsSync(output) ? JSON.parse(readFileSync(output)) : [];
    for (let i = 0; i < cases.length; i += 2) {
      const batch = cases.slice(i, i + 2).filter(c => !rows.some(r => r.caseId === c.id));
      const answers = await Promise.all(batch.map(c => evaluate(c, model, 'Analyst')));
      for (const answer of answers) {
        if (!original.some(r => r.caseId === answer.caseId && r.role === answer.role && r.inputDigest === answer.inputDigest)) {
          throw new Error('Extended Analyst inputs differ');
        }
        rows.push(answer);
      }
      writeFileSync(output + '.tmp', JSON.stringify(rows, null, 2));
      renameSync(output + '.tmp', output);
    }
  }));
} else if (recover) {
  for (const model of config.models.filter(m => m.provider === 'anthropic')) {
    const initial = JSON.parse(readFileSync(join(root, model.id + '.json')));
    const rows = [];
    for (const row of initial.filter(r => !r.choice)) {
      const item = cases.find(c => c.id === row.caseId);
      const retry = await evaluate(item, model, row.role);
      if (retry.inputDigest !== row.inputDigest) throw new Error('Retest inputs differ');
      rows.push(retry);
    }
    writeFileSync(join(root, model.id + '-retry.json'), JSON.stringify(rows, null, 2));
  }
} else {
  if (resume && existsSync(join(root, 'cases.json')) && sha256(JSON.parse(readFileSync(join(root, 'cases.json')))) !== sha256(cases)) {
    throw new Error('Cannot resume after a change to the cases');
  }
  writeFileSync(join(root, 'cases.json'), JSON.stringify(cases, null, 2));
  await Promise.all(models.map(async model => {
    const path = join(root, model.id + '.json');
    const rows = resume && existsSync(path) ? JSON.parse(readFileSync(path)) : [];
    for (const item of cases) {
      for (const role of ['Analyst', 'Risk Officer']) {
        const saved = rows.find(r => r.caseId === item.id && r.role === role);
        if (saved) {
          if (saved.inputDigest !== sha256(requestFor(item, role)) || (saved.model && saved.model !== model.model)) {
            throw new Error('Cannot resume after a change to the model or inputs');
          }
          continue;
        }
        rows.push(await evaluate(item, model, role));
        writeFileSync(path + '.tmp', JSON.stringify(rows, null, 2));
        renameSync(path + '.tmp', path);
      }
    }
    console.log(model.id, rows.length, 'completed', rows.filter(r => r.choice).length, 'valid');
  }));
  writeFileSync(join(root, localOnly ? 'local-run.json' : 'run.json'), JSON.stringify({ startedAt, resumed: resume, completedAt: new Date().toISOString(), models, cases: cases.length,
    source: 'synthetic policy cases, live inference, fixed proposal per risk review', corpusSha256: sha256(cases) }, null, 2));
  console.log(root);
}
