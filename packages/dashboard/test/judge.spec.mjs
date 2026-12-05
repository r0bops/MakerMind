import { test, expect } from '@playwright/test';
import { Transaction, getCreateAddress, verifyMessage } from 'ethers';
import { judgeClaimMessage } from '../../decision/starter-grant.mjs';

test('anyone can create a funded wallet and reopen its saved case', async ({ page }) => {
  test.setTimeout(90000);
  const claims = [];
  let deployment;
  let vaultAddress;
  await page.route('**/api/judge/wallet', async route => {
    const body = route.request().postDataJSON();
    expect(Object.keys(body).sort()).toEqual(['address', 'signature']);
    const { address, signature } = body;
    expect(verifyMessage(judgeClaimMessage(address), signature)).toBe(address);
    claims.push(address);
    await route.fulfill({ json: { address, status: 'funded', receipt: 'https://hashscan.io/testnet/transaction/example' } });
  });
  await page.route('https://testnet.hashio.io/api', async route => {
    const body = route.request().postDataJSON();
    function result(q) {
      switch (q.method) {
        case 'eth_chainId': return '0x128';
        case 'eth_blockNumber': return '0x1';
        case 'eth_getTransactionCount': return '0x0';
        case 'eth_getBalance': return '0x15af1d78b58c40000';
        case 'eth_estimateGas': return '0x3d0900';
        case 'eth_gasPrice': return '0x1dcd65000';
        case 'eth_call':
          if (vaultAddress && q.params[0].to?.toLowerCase() === vaultAddress.toLowerCase()) {
            const selector = q.params[0].data;
            return '0x' + (selector === '0x8da5cb5b' ? deployment.from.slice(2).toLowerCase() : '0').padStart(64, '0');
          }
          return '0x' + '4c4b40'.padStart(64, '0');
        case 'eth_sendRawTransaction':
          deployment = Transaction.from(q.params[0]);
          vaultAddress = getCreateAddress({ from: deployment.from, nonce: deployment.nonce });
          return deployment.hash;
        case 'eth_getTransactionReceipt': return deployment ? {
          transactionHash: deployment.hash, transactionIndex: '0x0', blockHash: '0x' + '11'.repeat(32),
          blockNumber: '0x1', from: deployment.from, to: null, contractAddress: vaultAddress,
          cumulativeGasUsed: '0x3d0900', gasUsed: '0x3d0900', effectiveGasPrice: '0x1dcd65000', logs: [],
          logsBloom: '0x' + '00'.repeat(256), type: '0x2', status: '0x1',
        } : null;
        default: throw new Error('Unexpected wallet RPC ' + q.method);
      }
    }
    const respond = q => ({ id: q.id, jsonrpc: '2.0', result: result(q) });
    await route.fulfill({ json: Array.isArray(body) ? body.map(respond) : respond(body) });
  });
  async function create() {
    await page.goto('/');
    await page.getByRole('link', { name: 'Open your desk' }).click();
    await page.getByRole('link', { name: 'Create a new wallet' }).click();
    await expect(page.getByLabel(/invitation/i)).toHaveCount(0);
    await page.getByLabel('Choose a wallet password').fill('test-password-for-this-browser');
    await page.getByRole('button', { name: 'Create and fund my testnet wallet' }).click();
    await expect(page.getByText('Starter funding confirmed.')).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('25.0 HBAR · 5.0 mmrUSDC · 5.0 mmrUSD')).toBeVisible();
  }
  await create();
  await expect(page.getByRole('button', { name: 'Manage vault' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: 'Your cases' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Create my LP vault' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  expect(deployment).toBeUndefined();
  await page.getByRole('button', { name: 'Create my LP vault' }).click();
  await page.getByRole('button', { name: 'Sign with my funding wallet' }).click();
  // Receipt reconciliation can use the wallet's 4.5-second polling retry.
  await expect(page.getByRole('link', { name: 'Confirmed owner transaction' })).toBeVisible({ timeout: 20000 });
  expect(deployment.from).toBe(claims[0]);
  expect(deployment.chainId).toBe(296n);
  expect(deployment.to).toBeNull();
  await expect(page.getByRole('link', { name: vaultAddress })).toBeVisible();
  await page.getByRole('button', { name: 'Cases and agents' }).click();
  await page.getByRole('button', { name: 'Price whipsaw' }).click();
  await expect(page.getByRole('heading', { name: 'Agent decisions' })).toBeVisible();
  await page.getByRole('button', { name: 'Lock wallet' }).click();
  await page.goto('/onboard');
  await page.getByRole('link', { name: 'Open saved wallet' }).click();
  await page.getByLabel('Wallet password').fill('test-password-for-this-browser');
  await page.getByRole('button', { name: 'Unlock my wallet' }).click();
  await page.getByRole('button', { name: 'Price whipsaw' }).click();
  await expect(page.getByText('Step 1 of 3')).toBeVisible();
  await page.goto('/');
  await create();
  expect(claims).toHaveLength(2);
  expect(claims[0]).not.toBe(claims[1]);
  expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('makermind.judge.case.')).length)).toBe(1);
  const records = await page.evaluate(() => Object.values(localStorage).filter(v => v.includes('keystore')));
  expect(records).toHaveLength(2);
  expect(records.join('')).not.toMatch(/privateKey|test-password-for-this-browser/);

  await page.getByRole('button', { name: 'Lock wallet' }).click();
  await page.getByLabel('Saved wallet').selectOption({ label: claims[0] });
  await page.getByLabel('Wallet password', { exact: true }).fill('test-password-for-this-browser');
  await page.getByRole('button', { name: 'Unlock my wallet' }).click();
  await expect(page.getByRole('heading', { name: 'Your cases' })).toBeVisible();
  expect(claims).toHaveLength(2);

  // Backups from the previous version can be restored using the password alone.
  const saved = records.map(JSON.parse).find(record => record.address === claims[1]);
  const backup = { ...JSON.parse(saved.keystore), judge: { invite: 'a'.repeat(64) } };
  await page.evaluate(() => localStorage.clear());
  await page.goto('/desk/wallet?new=1');
  await page.getByText('Restore an encrypted wallet backup').click();
  await page.getByLabel('Encrypted wallet backup', { exact: true }).setInputFiles({
    name: 'wallet.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)),
  });
  await page.getByLabel('Choose a wallet password').fill('test-password-for-this-browser');
  await page.getByRole('button', { name: 'Restore my wallet' }).click();
  await expect(page.getByText('Starter funding confirmed.')).toBeVisible({ timeout: 20000 });
  expect(claims).toEqual([claims[0], saved.address, saved.address]);
});
