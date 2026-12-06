// Browser, setup server and both agent workers run normally. Only the chain and inference provider are fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

test('classifies keys locally and runs both configured roles with endpoint-scoped credentials', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'makermind-models-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const scaffold = fileURLToPath(new URL('../../../scaffold', import.meta.url));
  await symlink(scaffold, join(dir, 'scaffold'));
  await mkdir(join(dir, '.makermind'));
  const legacyProfile = join(dir, '.makermind/operator.json');
  await writeFile(legacyProfile, JSON.stringify({ network: 'mainnet', owner: '0.0.800', agentAccount: '0.0.801',
    module: 'scaffold/example-agent.mjs' }));
  const preload = join(dir, 'chain.mjs');
  await writeFile(preload, `const original = globalThis.fetch;
    globalThis.fetch = (url, init) => {
      const target = new URL(url);
      if (target.hostname === 'mainnet-public.mirrornode.hedera.com') return Promise.resolve(Response.json({
        account: target.pathname.split('/').pop(), deleted: false, balance: { balance: 100000000, timestamp: '1.1' },
      }));
      if (target.hostname !== '127.0.0.1') throw new Error('Unexpected external request');
      return original(url, init);
    };`);
  const calls = [];
  const api = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { model } = JSON.parse(Buffer.concat(chunks));
    calls.push([model, req.headers.authorization, req.headers['x-api-key'], req.headers['anthropic-version']]);
    const answer = model === 'my-analyst' ? { choice: 'HOLD', safe_to_execute: false } :
      { verdict: 'VETO', evidence_match: true, execution_safe: false, policy_breach: true };
    const content = JSON.stringify(answer);
    res.end(JSON.stringify(req.url === '/v1/messages' ? { stop_reason: 'end_turn', content: [{ type: 'text', text: content }] } :
      { choices: [{ finish_reason: 'stop', message: { content } }] }));
  });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  t.after(() => api.close());
  const endpoint = 'http://127.0.0.1:' + api.address().port + '/v1/chat/completions';
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const server = spawn(process.execPath, [join(scaffold, 'setup-server.mjs')], { cwd: dir,
    env: { ...process.env, NODE_OPTIONS: '--import=' + preload, MAKERMIND_SETUP_PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => server.kill());
  await once(server.stdout, 'data');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const origin = 'http://127.0.0.1:' + port;
  await page.goto(origin);
  assert.equal(await page.getByRole('link', { name: /Set up my desk/ }).count(), 1);
  await page.goto(origin + '/desk');
  await page.waitForURL(origin + '/wallet');
  assert.equal(await page.locator('#owner').inputValue(), '');
  await page.locator('input[value=mainnet]').check();
  await page.locator('#owner').fill('0.0.100');
  await page.locator('#agent').fill('0.0.101');
  await page.locator('form[action="/profile"] button[type=submit]').click();
  await page.waitForURL(origin + '/agents');
  const [folder] = await readdir(join(dir, '.makermind/browsers'));
  const profileDir = join(dir, '.makermind/browsers', folder);
  const profileFile = join(profileDir, 'operator.json');
  for (const role of ['analyst', 'risk']) {
    await page.locator('[data-connect="' + role + '"]').click();
    assert.equal(await page.locator('#' + role).inputValue(), 'connected');
    const key = page.locator('#' + role + '-key');
    const provider = page.locator('#' + role + '-provider');
    await key.fill('sk-ant-fixture');
    assert.equal(await provider.inputValue(), 'anthropic');
    await key.fill("opaque-fixture-'" + role);
    assert.equal(await provider.inputValue(), '');
    assert.deepEqual(await provider.locator('optgroup').evaluateAll(groups => groups.map(group => group.label)),
      ['Model providers', 'Hosted inference and gateways', 'Local and custom endpoints']);
    await provider.selectOption(role === 'risk' ? 'local' : 'other');
    if (role === 'risk') await page.locator('#risk-format').selectOption('messages');
    await page.locator('[name=' + role + '-endpoint]').fill(role === 'risk' ? endpoint.replace('/chat/completions', '/messages') : endpoint);
    await page.locator('#' + role + '-model').fill('my-' + role);
  }
  // Verify the real POST and its destination without starting Next.js in this fixture server.
  await page.route(origin + '/agents', async route => {
    const response = await route.fetch({ maxRedirects: 0 });
    assert.equal(response.status(), 303);
    assert.equal(response.headers().location, '/desk');
    await route.fulfill({ contentType: 'text/html', body: '<p>Desk redirect verified</p>' });
  }, { times: 1 });
  assert.equal(calls.length, 0);
  await page.getByRole('button', { name: /Save agents/ }).click();
  await page.getByText('Desk redirect verified').waitFor();
  let state;
  await t.waitFor(async () => {
    state = await (await page.request.get(origin + '/operator-state')).json();
    assert.equal(state.pending, false);
  }, { timeout: 15000 });
  assert.ok(state.result, JSON.stringify(state));
  assert.equal(state.result.proposal.action, 'HOLD');
  assert.equal(state.result.risk.verdict, 'VETO');
  assert.deepEqual(calls, [
    ['my-analyst', "Bearer opaque-fixture-'analyst", undefined, undefined],
    ['my-risk', undefined, "opaque-fixture-'risk", '2023-06-01'],
  ]);
  const profile = await readFile(profileFile, 'utf8');
  assert.ok(!profile.includes('opaque-fixture'));
  assert.equal((await stat(join(profileDir, '.env.providers'))).mode & 0o777, 0o600);
  await page.goto(origin + '/agents');
  assert.equal(await page.locator('#analyst-key').inputValue(), '');
  assert.equal(await page.locator('#analyst-model').inputValue(), 'my-analyst');
  assert.ok(!(await page.content()).includes('opaque-fixture'));
  const second = await browser.newPage();
  await second.goto(origin);
  assert.equal(await second.getByRole('link', { name: /Set up my desk/ }).count(), 1);
  assert.equal((await second.request.get(origin + '/operator-state')).status(), 401);
  await second.goto(origin + '/agents');
  await second.waitForURL(origin + '/wallet');
  assert.equal(await second.locator('#owner').inputValue(), '');
  await second.locator('input[value=mainnet]').check();
  await second.locator('#owner').fill('0.0.102');
  await second.locator('#agent').fill('0.0.103');
  await second.locator('form[action="/profile"] button[type=submit]').click();
  await second.waitForURL(origin + '/agents');
  assert.equal(await second.locator('#analyst').inputValue(), 'starter');
  assert.equal((await second.request.get(origin + state.replay)).status(), 404);
  const secondSettings = await second.content();
  assert.ok(!secondSettings.includes('my-analyst') && !secondSettings.includes('my-risk'));
  const ownState = await page.evaluate(async () => (await fetch('/operator-state')).json());
  assert.equal(ownState.owner, '0.0.100');
  assert.equal(JSON.parse(await readFile(legacyProfile)).owner, '0.0.800');
  const returning = await browser.newContext({ storageState: await page.context().storageState() });
  const tab = await returning.newPage();
  await tab.goto(origin);
  assert.equal(await tab.getByRole('link', { name: /Open my desk/ }).count(), 1);
  await returning.close();
  await page.locator('[name=analyst-endpoint]').fill('https://different.example/v1/chat/completions');
  await page.getByRole('button', { name: /Save agents/ }).click();
  await page.getByRole('alert').filter({ hasText: /API key/ }).waitFor();
  assert.equal(calls.length, 2);
});
