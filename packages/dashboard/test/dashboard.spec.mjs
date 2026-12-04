import { expect, test } from '@playwright/test';
import { Interface, ZeroAddress } from 'ethers';

const account = '0x8eed9b6fbe43e34a683fb467ffbb7e6f82dbc4cb';
const address = '0x0000000000000000000000000000000000b2d9ea';
const asset = '0x0000000000000000000000000000000000b2d961';
const outcome = '0x' + '2'.repeat(64);
const ABI = new Interface(['function transfer(address,uint256)', 'function setExecutor(address)']);
const timeline = [{
  id: 'stock-4', name: 'Reduce liquidity by 60%', market: 'USDC / tSTOCK', verified: true, status: 'Approved with veto',
  details: 'The Risk Officer rejected the 90% alternative at the mandate limit.',
  links: { proposal: 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/7',
    verdict: 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/8' },
  receipt: 'https://hashscan.io/testnet/transaction/' + outcome,
  alternatives: [{ id: 'reduce-60', versusHold: '-441095', outcome: 'Selected' },
    { id: 'reduce-90', versusHold: '-12022', outcome: 'MANDATE_SIZE_LIMIT' }],
}];

async function mockVault(page, options = {}) {
  const state = {
    live: options.live ?? true, network: 'hedera:testnet', vault: '0.0.11721194', address, block: '43899380',
    owner: '0.0.11720073', ownerAddress: account, liquidity: '0',
    executor: '0x101fd4c684bc79cd8d132643db00ccb9aadd1ef2', withdrawOnly: true,
    assets: [
      { id: '0.0.11721057', symbol: 'mmrUSDC', decimals: 6, balance: '36421964', address: asset },
      { id: '0.0.11721058', symbol: 'mmrUSD', decimals: 6, balance: '19445353',
        address: '0x0000000000000000000000000000000000b2d962' },
    ],
  };
  await page.route('**/api/vault', (route) => route.fulfill({ json: { vault: state, timeline } }));
  await page.route('**/api/receipt?id=*', async (route) => {
    const submissions = await page.evaluate(() => window.testWalletSubmissions);
    const latest = submissions.at(-1);
    if (latest.to === asset) state.assets[0].balance = '37671964';
    if (latest.to === address) state.executor = null;
    await route.fulfill({ json: { status: 'success', link: 'https://hashscan.io/testnet/transaction/' + outcome } });
  });
  await page.addInitScript(({ owner, hash }) => {
    window.testWalletSubmissions = [];
    window.ethereum = {
      async request({ method, params }) {
        if (method === 'eth_chainId') return '0x128';
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [owner];
        if (method === 'eth_sendTransaction') {
          window.testWalletSubmissions.push(params[0]);
          return hash;
        }
        throw new Error('Unexpected action ' + method);
      },
    };
  }, { owner: options.wallet ?? account, hash: outcome });
  return state;
}

async function connect(page) {
  await page.getByRole('button', { name: 'Connect wallet' }).click();
  await page.getByRole('button', { name: 'Browser wallet' }).click();
  await expect(page.getByRole('button', { name: /Disconnect/ })).toBeVisible();
}

test('shows exposure and the rejected alternative with a receipt link', async ({ page }) => {
  await mockVault(page);
  await page.goto('/vault');
  await expect(page.getByRole('heading', { name: 'Mandate overview' })).toBeVisible();
  await expect(page.getByText('Withdraw-only', { exact: true })).toBeVisible();
  await expect(page.getByText('64.99%', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Guarded' }).click();
  await expect(page.getByText('45%–55%', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Decision trail', exact: true }).click();
  await expect(page.getByText('Vetoed · size limit')).toBeVisible();
  await expect(page.getByRole('link', { name: 'HashScan' })).toHaveAttribute('href', 'https://hashscan.io/testnet/transaction/' + outcome);
});

test('streams replayed scores, a Hedera veto, payment and hedge evidence', async ({ page }) => {
  await mockVault(page);
  await page.goto('/vault');
  await page.getByRole('button', { name: 'Agent activity', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Agent activity', exact: true }).last()).toBeVisible();
  await expect(page.getByText(/Replay receipt history · live producers pending:/)).toBeVisible();
  await expect(page.getByText(/Quant engine scored reduce-60 at/).first()).toBeVisible({ timeout: 12_000 });
  const veto = page.locator('.agent-lane li').filter({ hasText: /Risk Officer vetoed the 60% reduction/ });
  await expect(veto.getByRole('link')).toHaveAttribute('href',
    'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720942/messages/2', { timeout: 12_000 });
  await expect(page.getByText('0.0250 HBAR of 0.025 HBAR cap')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('img', { name: 'Base exposure 64.99 percent' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Receipt ↗' }).first()).toHaveAttribute('href', /hashscan\.io\/testnet\/transaction/);
});

test('the owner can review a deposit and revoke the executor, with state refreshed after each receipt', async ({ page }) => {
  await mockVault(page);
  await page.goto('/vault');
  await expect(page.getByRole('button', { name: 'Deposit', exact: true })).toBeDisabled();
  await connect(page);
  await page.getByRole('button', { name: 'Deposit', exact: true }).click();
  await page.getByLabel('Amount').fill('1.25');
  await page.getByRole('button', { name: 'Confirm in wallet' }).click();
  await expect(page.getByText('Deposit confirmed in vault custody.')).toBeVisible();
  await expect(page.getByText('37.671964')).toBeVisible();
  const calls = await page.evaluate(() => window.testWalletSubmissions);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ from: account, to: asset, data: ABI.encodeFunctionData('transfer', [address, 1250000n]) });

  await page.getByRole('button', { name: 'Pause desk' }).click();
  await page.getByRole('button', { name: 'Confirm in wallet' }).click();
  await expect(page.getByText('Executor access revoked.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Executor revoked' })).toBeDisabled();
  const [_, pause] = await page.evaluate(() => window.testWalletSubmissions);
  expect(pause).toMatchObject({ from: account, to: address, data: ABI.encodeFunctionData('setExecutor', [ZeroAddress]) });
});

test('blocks writes for another wallet and stays usable on a narrow screen', async ({ page }) => {
  await mockVault(page, { wallet: '0x' + '1'.repeat(40) });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/vault');
  await connect(page);
  await expect(page.getByText(/This wallet can view the dashboard/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Deposit', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Pause desk' })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('keeps the session vault visible and blocks owner actions when its balances are unavailable', async ({ page }) => {
  const vault = await mockVault(page, { live: false });
  vault.vault = '0.0.11722277';
  vault.owner = null;
  vault.ownerAddress = null;
  vault.liquidity = null;
  for (const asset of vault.assets) asset.balance = null;
  await page.goto('/vault');
  await expect(page.getByText('Vault 0.0.11722277', { exact: false })).toBeVisible();
  await expect(page.getByText('Waiting for testnet')).toBeVisible();
  await expect(page.getByLabel('Current base share unavailable')).toBeVisible();
  await connect(page);
  await expect(page.getByText('Owner actions become available after the vault owner is verified on testnet.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Deposit', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Pause desk' })).toBeDisabled();
  expect(await page.evaluate(() => window.testWalletSubmissions)).toHaveLength(0);
});
