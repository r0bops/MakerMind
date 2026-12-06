// Browser and receipt verification for the release URL supplied by the operator.
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import settlement from '../../decision/fixtures/hedera-depeg-desk-run.json' with { type: 'json' };

const [url, revision] = process.argv.slice(2);
if (!url || !/^[a-f0-9]{40}$/.test(revision ?? '')) throw new Error('Supply the release URL and full expected Git revision');
const base = new URL(url).origin;
const swapHash = '0xc3a43056a01819865bdb97b166feb0ac82e5b56019de5c747d3a3b74f7917ce0';
const mirror = 'https://testnet.mirrornode.hedera.com/api/v1/contracts/results/';
async function verifyRevision() {
  const response = await fetch(base + '/deployment-revision', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
  assert.equal(response.status, 200);
  assert.equal((await response.text()).trim(), revision, 'The hosted revision differs from the release under test');
}
await verifyRevision();
const browser = await chromium.launch();
try {
  for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    try {
      assert.equal((await page.goto(base + '/demo', { waitUntil: 'domcontentloaded' })).status(), 200);
      await expect(page.getByText('Recorded decision · Hedera testnet position #530', { exact: true })).toBeVisible();
      await expect(page.locator('#hedera-decision .decision-head').getByText('ESCALATE', { exact: true })).toBeVisible();
      const receipt = page.getByRole('link', { name: 'Reduction receipt' });
      await receipt.waitFor();
      await page.getByText('Verify another testnet swap', { exact: true }).click();
      await page.getByLabel('Hedera transaction hash').fill(swapHash);
      const lookup = page.waitForResponse(response => new URL(response.url()).searchParams.get('hash') === swapHash);
      await page.getByRole('button', { name: 'Verify swap' }).click();
      const response = await lookup;
      assert.equal(response.status(), 200);
      const { trade } = await response.json();
      assert.equal(trade.hash, swapHash);
      assert.deepEqual(trade.input, { token: 'mmrUSDC', amount: '0.5' });
      await expect(page.getByText('Testnet swap verified', { exact: true })).toBeVisible({ timeout: 30000 });
      const href = new URL(await receipt.getAttribute('href'));
      assert.equal(href.origin, 'https://hashscan.io');
      const [, hash] = /^\/testnet\/transaction\/(0x[a-f0-9]{64})$/.exec(href.pathname) ?? [];
      assert.equal(hash, settlement.exits[0].result.hash, 'Expected the recorded reduction receipt');
      const [explorer] = await Promise.all([context.waitForEvent('page'), receipt.click()]);
      await explorer.waitForURL(href.href, { waitUntil: 'commit' });
      await explorer.close();
      const result = await context.request.get(mirror + hash);
      assert.ok(result.ok());
      const chain = await result.json();
      assert.equal(chain.hash.toLowerCase(), hash);
      assert.equal(chain.result, 'SUCCESS');
      await page.getByRole('link', { name: 'Funded positions', exact: true }).click();
      await expect(page.getByTestId('funded-desk')).toBeVisible({ timeout: 30000 });
      await page.route('**/api/desk/demo', route => route.fulfill({ status: 503, json: { error: 'Receipt source unavailable' } }));
      await page.goto(base + '/demo', { waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('button', { name: 'Retry verification' })).toBeVisible();
      await expect(page.getByText('Recorded decision · Hedera testnet position #530', { exact: true })).toBeVisible();
      console.log(`${viewport.width}×${viewport.height}: funded desk, #530 escalation, 0.5 mmrUSDC swap, recorded reduction ${hash}, receipt outage and retry`);
    } finally { await context.close(); }
  }
  await verifyRevision();
  console.log('Verified release ' + revision);
} finally { await browser.close(); }
