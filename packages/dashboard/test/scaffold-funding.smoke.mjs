// Run directly with node --test. Only the wallet and public chain reads are fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { chromium } from 'playwright';

test('owner reviews two mainnet top-ups, recovers a pending transfer on reload and skips funded balances', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'makermind-funding-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const owner = '0x' + 'a'.repeat(40), agent = '0x' + 'b'.repeat(40), vault = '0x' + 'c'.repeat(40);
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const server = spawn(process.execPath, [fileURLToPath(new URL('../../../scaffold/setup-server.mjs', import.meta.url))],
    { cwd: dir, env: { ...process.env, MAKERMIND_SETUP_PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => server.kill());
  await once(server.stdout, 'data');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + port + '/wallet');
  const [folder] = await readdir(join(dir, '.makermind/browsers'));
  await writeFile(join(dir, '.makermind/browsers', folder, 'operator.json'), JSON.stringify({
    network: 'mainnet', owner, agentAccount: agent, module: 'scaffold/example-agent.mjs',
  }));
  const fixture = () => page.evaluate(() => JSON.parse(localStorage.fixture || '{"sends":[],"balances":{}}'));
  await page.route('**/funding-recipients?*', async route => {
    const state = await fixture();
    if (new URL(route.request().url()).searchParams.has('originalHead') && state.advanced)
      return route.fulfill({ status: 400, json: { error: 'The owner nonce changed.' } });
    await route.fulfill({ json: {
      owner, agent, vault: new URL(route.request().url()).searchParams.get('vault'),
      balances: { owner: '0x500000000000000000', agent: state.balances[agent] || '0x0', vault: state.balances[vault] || '0x0' },
      gas: '0x5208', price: '0x1', head: '0x10', nonce: '0x' + state.sends.length.toString(16),
    } });
  });
  await page.route('**/funding-receipt?*', async route => {
    const state = await fixture();
    const tx = state.sends.find(x => x.hash === new URL(route.request().url()).searchParams.get('hash'));
    await route.fulfill({ json: tx && !state.delay ? {
      receipt: { transactionHash: tx.hash, blockHash: '0xabc', blockNumber: '0x11', status: '0x1' },
      tx, block: { hash: '0xabc' },
    } : { receipt: null } });
  });
  await page.addInitScript(({ owner, agent }) => {
    const read = () => JSON.parse(localStorage.fixture || '{"sends":[],"balances":{}}');
    const save = x => { localStorage.fixture = JSON.stringify(x); };
    window.ethereum = { request: async ({ method, params = [] }) => {
      const state = read();
      switch (method) {
        case 'eth_accounts': case 'eth_requestAccounts': return [state.wrongOwner ? agent : owner];
        case 'eth_chainId': return '0x127';
        case 'eth_sendTransaction': {
          if (state.rateLimited || params[0].gasPrice !== '0x1' || params[0].type !== '0x0' || params[0].nonce == null)
            throw new Error('RPC 0x127 Custom eth_gasPrice: Request is being rate limited.');
          if (state.reject) throw Object.assign(new Error('Rejected'), { code: 4001 });
          const hash = '0x' + String(state.sends.length + 1).padStart(64, '0');
          state.sends.push({ ...params[0], hash, blockHash: '0xabc', input: '0x' });
          state.balances[params[0].to] = params[0].value;
          save(state);
          return hash;
        }
        default: throw new Error('Request is being rate limited: ' + method);
      }
    } };
  }, { owner, agent });
  await page.goto('http://127.0.0.1:' + port + '/owner-funding');
  const set = changes => page.evaluate(changes => {
    localStorage.fixture = JSON.stringify({ sends: [], balances: {}, ...JSON.parse(localStorage.fixture || '{}'), ...changes });
  }, changes);
  const authorize = page.getByRole('button', { name: 'Authorize transfers in wallet' });
  async function preview() {
    await page.locator('#agent-target').fill('2');
    await page.locator('#fund-vault').fill(vault);
    await page.locator('#vault-target').fill('1');
    await page.getByRole('button', { name: 'Preview funding' }).click();
  }
  await set({ wrongOwner: true });
  await preview();
  await authorize.click();
  await page.getByText('Select the saved Hedera owner account in your wallet.').waitFor();
  await set({ wrongOwner: false, reject: true });
  await preview();
  await authorize.click();
  await page.getByText('Rejected', { exact: true }).waitFor();
  await set({ reject: false, rateLimited: true });
  await preview();
  await authorize.click();
  await page.getByText(/The wallet could not fetch its gas price/).waitFor();
  // Earlier versions saved the pre-sign block without a nonce or hash.
  await page.evaluate(() => {
    const key = 'makermind.mainnet.owner-funding.v1';
    const item = JSON.parse(localStorage[key]);
    delete item.nonce;
    localStorage[key] = JSON.stringify(item);
  });
  await page.reload();
  await set({ rateLimited: false, advanced: true });
  await page.locator('#fund-retry').click();
  await page.getByText('The owner nonce changed.').waitFor();
  assert.equal(await authorize.isVisible(), false);
  await set({ advanced: false, delay: true });
  await page.locator('#fund-retry').click();
  await page.getByText(/Owner nonce checked/).waitFor();
  await authorize.click();
  await page.waitForFunction(() => document.querySelector('#fund-status').textContent.startsWith('Submitted'));
  await page.reload();
  assert.equal(await authorize.isVisible(), false);
  await set({ delay: false });
  await page.getByRole('button', { name: 'Check pending transfer' }).click();
  await page.getByText(/Preview balances to continue/).waitFor();
  await preview();
  await authorize.click();
  await page.getByText('Funding complete. Continue to agents.').waitFor();
  await preview();
  await page.getByText('Both requested targets are already funded.').waitFor();
  const sent = await page.evaluate(() => JSON.parse(localStorage.fixture).sends);
  assert.deepEqual(sent.map(x => [x.from, x.to, x.chainId, BigInt(x.value)]), [
    [owner, agent, '0x127', 2n * 10n ** 18n], [owner, vault, '0x127', 10n ** 18n],
  ]);
});
