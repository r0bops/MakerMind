import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { advancePaper, readPaper, savePaper } from '../../../scaffold/paper-desk.mjs';
import { defaultDesk, example } from '../../../scaffold/operator-profile.mjs';

const profile = { module: example, desk: defaultDesk };
const modelModule = 'scaffold/model-agents.mjs';
const models = { module: modelModule, desk: { ...defaultDesk, riskModule: modelModule } };
function snapshot() {
  const opening = { usdc: 0.409569, weth: 0.00014276 };
  return { revision: 'a', opening, inventory: opening, openingPrice: 1400, price: 1400, reserveMet: true, step: 0, history: [] };
}

test('wallet-sized paper fills conserve inventory after fees and compare against holding', async () => {
  const book = snapshot();
  const buy = await advancePaper(book, 'up', profile);
  const row = buy.history.at(-1);
  assert.deepEqual(book.inventory, book.opening);
  assert.equal(row.choice, 'BUY');
  assert.equal(row.filled, true);
  assert(buy.inventory.weth > book.inventory.weth);
  assert(-row.usdcChange <= (book.inventory.usdc + book.inventory.weth * row.price) / 4);
  assert(row.versusHold < 0);
  const sell = await advancePaper(buy, 'down', profile);
  assert.equal(sell.history.at(-1).choice, 'SELL');
  assert(sell.inventory.usdc > buy.inventory.usdc);
  assert(sell.inventory.weth >= 0);
  assert.deepEqual(sell.opening, book.opening);
  const flat = await advancePaper(sell, 'flat', profile);
  assert.equal(flat.history.at(-1).choice, 'HOLD');
  assert.deepEqual(flat.inventory, sell.inventory);
  assert.notEqual(sell.id, flat.id);
});

test('hard limits and model errors preserve paper balances', async () => {
  for (const [scenario, reserveMet] of [['up', false], ['stale', true]]) {
    const book = { ...snapshot(), reserveMet };
    const result = await advancePaper(book, scenario, profile);
    assert.equal(result.history[0].verdict, 'VETO');
    assert.deepEqual(result.inventory, book.opening);
  }
  const calls = [];
  const book = snapshot();
  const veto = await advancePaper(book, 'up', models, '/some-browser', async (role, model, input, questions, dir) => {
    calls.push(role);
    assert.equal(dir, '/some-browser');
    assert.equal(JSON.parse(input).mode, 'paper only');
    if (role === 'analyst') return { choice: 'BUY', executeProbability: 1 };
    return { verdict: 'VETO', policyBreach: 1, evidenceMatch: 1, executionSafe: 1 };
  });
  assert.deepEqual(calls, ['analyst', 'risk']);
  assert.equal(veto.history[0].verdict, 'VETO');
  assert.deepEqual(veto.inventory, book.opening);
  const declined = await advancePaper(book, 'up', models, '', async () => ({ choice: 'BUY', executeProbability: 0 }));
  assert.equal(declined.history[0].verdict, 'ESCALATE');
  assert.deepEqual(declined.inventory, book.opening);
  const unavailable = await advancePaper(book, 'up', models, '', async () => { throw Error('unavailable'); });
  assert.equal(unavailable.history[0].verdict, 'ESCALATE');
  assert.deepEqual(unavailable.inventory, book.opening);
});

test('paper ledger only resumes for its browser directory and profile revision', async t => {
  const root = await mkdtemp(join(tmpdir(), 'paper-desk-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const book = await advancePaper(snapshot(), 'up', profile);
  await savePaper(root, book);
  assert.deepEqual(await readPaper(root, 'a'), book);
  assert.equal(await readPaper(root, 'b'), null);
  assert.equal(await readPaper(join(root, 'other-browser'), 'a'), null);
});

test('paper role events follow the actual work and committed fills remain the caller’s responsibility', async () => {
  const events = [];
  const ask = async role => {
    const last = events.at(-1);
    assert.equal(last.role, role === 'analyst' ? 'Analyst' : 'Risk Officer');
    assert.equal(last.status, role === 'analyst' ? 'Reviewing' : 'Checking');
    return role === 'analyst' ? { choice: 'BUY', executeProbability: 1 } :
      { verdict: 'VETO', policyBreach: 1, evidenceMatch: 1, executionSafe: 1 };
  };
  const result = await advancePaper(snapshot(), 'up', models, '', ask, event => events.push(event));
  assert.deepEqual(events.map(({role, status}) => [role, status]), [
    ['Quant', 'Scoring'], ['Quant', 'Scored'], ['Analyst', 'Reviewing'], ['Analyst', 'BUY'],
    ['Risk Officer', 'Checking'], ['Risk Officer', 'VETO'],
  ]);
  assert.equal(result.history[0].filled, false);
});

test('hypothetical ETH news is bound to an observed pool mark and never falls back to invented prices', async () => {
  const reference = { price: 1500, block: '321', at: '2026-12-06T16:00:00Z' };
  for (const [scenario, move] of [['ethDemand', 0.03], ['ethDelay', -0.05]]) {
    const book = await advancePaper(snapshot(), scenario, profile, '', undefined, undefined, async () => reference);
    const row = book.history[0];
    assert.equal(row.price, reference.price * (1 + move));
    assert.equal(row.news.hypothetical, true);
    assert.deepEqual(row.news.reference, reference);
    const stale = await advancePaper(book, 'stale', profile);
    assert.equal(stale.price, row.price);
    assert.equal(stale.history.at(-1).verdict, 'VETO');
  }
  await assert.rejects(advancePaper(snapshot(), 'ethDemand', profile, '', undefined, undefined,
    async () => { throw Error('Price unavailable'); }), /Price unavailable/);
});
