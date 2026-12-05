import { expect, test } from '@playwright/test';

const hash = '0x' + 'a'.repeat(64);
const owner = '0x8eed9b6fbe43e34a683fb467ffbb7e6f82dbc4cb';
const gasPrice = '0x1d65161e800';
const signerBalance = '0x8ac7230489e80000';
const proof = {
  trade: {
    url: `https://hashscan.io/testnet/transaction/${hash}`, price: '0.992',
    input: { token: 'mmrUSDC', amount: '7.77' }, output: { token: 'mmrUSD', amount: '7.71' },
  },
  proposal: { reduced: '30', serial: '495', url: 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720942/messages/5' },
  risk: { url: 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720942/messages/6' },
  approval: { url: `https://hashscan.io/testnet/transaction/${hash}` },
  settlement: { url: `https://hashscan.io/testnet/transaction/${hash}`, collected: [{ token: 'mmrUSDC', amount: '10.6' }] },
};
const funding = {
  owner, status: 'ready', vault: '0.0.11721194', executor: '0.0.11719995',
  action: { kind: 'heartbeat', label: 'Re-arm vault', to: '0x0000000000000000000000000000000000b2d9ea',
    data: '0x0123', gas: '0x2191c0', detail: 'Re-enables the restricted executor.' },
};

test('judges reach the receipt walkthrough and can verify a swap without signing', async ({ page }) => {
  await page.route('**/api/desk/demo**', (route) => route.fulfill({
    json: new URL(route.request().url()).searchParams.has('hash')
      ? { mode: 'testnet', trade: proof.trade, verdict: 'HOLD', reason: 'No independent reference price.' }
      : proof,
  }));
  await page.goto('/onboard');
  await page.getByRole('link', { name: 'Open testnet demo' }).click();
  await expect(page.getByRole('heading', { name: 'From swap to settlement' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Reduction receipt' })).toHaveAttribute('href', proof.settlement.url);
  await page.getByText('Verify another testnet swap', { exact: true }).click();
  await page.getByLabel('Hedera transaction hash').fill(`https://hashscan.io/testnet/transaction/${hash}`);
  await page.getByRole('button', { name: 'Verify swap' }).click();
  await expect(page.getByRole('status')).toContainText('HOLD · Preview');
});

test('funding refuses a different wallet and refuses to sign a changed action', async ({ page }) => {
  let next = funding;
  await page.route('**/api/desk/demo/funding', (route) => route.fulfill({ json: next }));
  await page.addInitScript((expected) => {
    window.demoCalls = [];
    window.demoAccount = '0x' + 'b'.repeat(40);
    window.ethereum = { request: async ({ method }) => {
      window.demoCalls.push(method);
      if (method === 'eth_chainId') return '0x128';
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [window.demoAccount ?? expected];
      if (method === 'eth_sendTransaction') throw new Error('Unexpected submission');
    } };
  }, owner);
  await page.goto('/demo/funding');
  await page.getByRole('button', { name: 'Connect LP owner' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Choose the LP owner account' })).toBeVisible();
  await page.evaluate((expected) => { window.demoAccount = expected; }, owner);
  await page.getByRole('button', { name: 'Connect LP owner' }).click();
  await expect(page.getByRole('button', { name: 'Review in MetaMask' })).toBeVisible();
  next = { ...funding, action: { ...funding.action, data: '0x0456' } };
  await page.getByRole('button', { name: 'Review in MetaMask' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Funding state changed' })).toBeVisible();
  expect(await page.evaluate(() => window.demoCalls)).not.toContain('eth_sendTransaction');
});

test('an owner-signed mint approval hands the verified hash to the restricted executor', async ({ page }) => {
  let confirmed = false;
  const action = { ...funding.action, kind: 'mint-approval', label: 'Approve one liquidity mint' };
  await page.route('**/api/desk/demo/funding', (route) => route.fulfill({
    json: confirmed ? { ...funding, status: 'owner-approved', executorAddress: '0x' + '3'.repeat(40),
      approval: { hash, expiresAt: '2026-12-05T12:00:00.000Z' }, action: { ...action, kind: 'execute-mint', detail: 'Submit the approved mint' } }
      : { ...funding, action },
  }));
  await page.route('**/api/receipt?**', (route) => {
    confirmed = true;
    return route.fulfill({ json: { status: 'success' } });
  });
  await page.addInitScript(({ expectedOwner, transactionHash, gasPrice, signerBalance }) => {
    window.ethereum = { request: async ({ method, params }) => {
      if (method === 'eth_chainId') return '0x128';
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [expectedOwner];
      if (method === 'eth_gasPrice') return gasPrice;
      if (method === 'eth_getBalance') return signerBalance;
      if (method === 'eth_sendTransaction') {
        window.demoSigned = params[0];
        return transactionHash;
      }
    } };
  }, { expectedOwner: owner, transactionHash: hash, gasPrice, signerBalance });
  await page.goto('/demo/funding');
  await page.getByRole('button', { name: 'Connect LP owner' }).click();
  await page.getByRole('button', { name: 'Review in MetaMask' }).click();
  await expect(page.getByRole('heading', { name: 'Owner approved the mint' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Verified owner approval' })).toHaveAttribute('href', `https://hashscan.io/testnet/transaction/${hash}`);
  await expect(page.getByRole('button', { name: 'Connect restricted executor' })).toBeVisible();
  expect(await page.evaluate(() => window.demoSigned)).toEqual({
    from: owner, to: action.to, data: action.data, gas: action.gas, value: '0x0', maxFeePerGas: gasPrice, maxPriorityFeePerGas: '0x0',
  });
});

test('a reloaded approval submits the exact payable mint only from the restricted executor', async ({ page }) => {
  const executorAddress = '0x' + '3'.repeat(40);
  const action = { ...funding.action, kind: 'execute-mint', value: '0x7a120', detail: 'Submit the approved mint.' };
  let executed = false;
  await page.route('**/api/desk/demo/funding', (route) => route.fulfill({
    json: executed
      ? { ...funding, status: 'funded', funded: { serial: '512', transaction: hash } }
      : { ...funding, status: 'owner-approved', executorAddress, action, approval: { hash, expiresAt: '2026-12-05T12:00:00.000Z' } },
  }));
  await page.route('**/api/receipt?**', (route) => {
    executed = true;
    return route.fulfill({ json: { status: 'success' } });
  });
  await page.addInitScript(({ expectedOwner, transactionHash, gasPrice }) => {
    window.demoAccount = expectedOwner;
    window.ethereum = { request: async ({ method, params }) => {
      if (method === 'eth_chainId') return '0x128';
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [window.demoAccount];
      if (method === 'eth_gasPrice') return gasPrice;
      if (method === 'eth_getBalance') return window.demoSignerBalance ?? '0x0';
      if (method === 'eth_sendTransaction') { window.demoSigned = params[0]; return transactionHash; }
    } };
  }, { expectedOwner: owner, transactionHash: hash, gasPrice });
  await page.goto('/demo/funding');
  await page.reload();
  await expect(page.getByRole('link', { name: 'Verified owner approval' })).toHaveAttribute('href', `https://hashscan.io/testnet/transaction/${hash}`);
  await page.getByRole('button', { name: 'Connect restricted executor' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Choose the restricted executor' })).toBeVisible();
  expect(await page.evaluate(() => window.demoSigned)).toBeUndefined();
  await page.evaluate((address) => { window.demoAccount = address; }, executorAddress);
  await page.getByRole('button', { name: 'Connect restricted executor' }).click();
  await page.getByRole('button', { name: 'Review approved mint in MetaMask' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The signing wallet has 0.0 HBAR' })).toBeVisible();
  expect(await page.evaluate(() => window.demoSigned)).toBeUndefined();
  await page.evaluate((balance) => { window.demoSignerBalance = balance; }, signerBalance);
  await page.getByRole('button', { name: 'Review approved mint in MetaMask' }).click();
  await expect(page.getByRole('link', { name: 'View funded position', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.demoSigned)).toEqual({
    from: executorAddress, to: action.to, data: action.data, gas: action.gas, value: action.value, maxFeePerGas: gasPrice, maxPriorityFeePerGas: '0x0',
  });
});

test('the trader reviews a capped swap and opens the receipt in the risk preview', async ({ page }) => {
  const wallet = '0xb91096fb0bd1ebcc9c11290cbad317956e38e889';
  const action = { kind: 'swap', label: 'Swap 0.5 mmrUSDC', to: '0x0000000000000000000000000000000000159398',
    data: '0x0123', gas: '0x27ac40' };
  await page.route('**/api/desk/demo/trader', (route) => route.fulfill({
    json: { status: 'ready', account: '0.0.11721056', wallet, pool: '0.0.11721059', quote: '0.495', minimum: '0.4851', action },
  }));
  await page.route('**/api/receipt?**', (route) => route.fulfill({ json: { status: 'success' } }));
  await page.route('**/api/desk/demo?hash=**', (route) => route.fulfill({
    json: { mode: 'testnet', trade: proof.trade, verdict: 'HOLD', reason: 'No independent reference price.',
      currentVault: { status: 'empty', vault: funding.vault, asOf: { block: '43899637', at: '2026-12-05T12:00:00.000Z' }, positions: [] } },
  }));
  await page.route('**/api/desk/demo', (route) => route.fulfill({ json: proof }));
  await page.addInitScript(({ trader, tx }) => {
    window.ethereum = { request: async ({ method }) => {
      if (method === 'eth_chainId') return '0x128';
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [trader];
      if (method === 'eth_sendTransaction') return tx;
    } };
  }, { trader: wallet, tx: hash });
  await page.goto('/demo/trader');
  await expect(page.getByText('0.4851 mmrUSD')).toBeVisible();
  await page.getByRole('button', { name: 'Connect trader wallet' }).click();
  await page.getByRole('button', { name: 'Review in MetaMask' }).click();
  await page.getByRole('link', { name: 'Review the verified swap and risk preview' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'HOLD · Preview' })).toBeVisible();
  await expect(page.getByText('The vault has no active position in this pool.')).toBeVisible();
  await expect(page.getByText('43899637')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Fund this vault' })).toHaveAttribute('href', '/demo/funding');
});
