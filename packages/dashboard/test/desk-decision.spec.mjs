import { expect, test } from '@playwright/test';
import { Interface } from 'ethers';

const owner = '0.0.11720073';
const account = '0x8eed9b6fbe43e34a683fb467ffbb7e6f82dbc4cb';
const vault = '0.0.11722277';
const vaultAddress = '0x0000000000000000000000000000000000b2d9ea';
const hash = '0x' + '2'.repeat(64);
const abi = new Interface(['function approveReduction(uint256 nonce,(uint256 serial,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline) terms)']);
const terms = { serial: '493', liquidity: '3000000000', amount0Min: '1', amount1Min: '1', deadline: 1893456000, nonce: '7' };
const decision = (overrides = {}) => ({ id: 'desk:dec-1', owner, vault, network: 'hedera:testnet', asset: 'tsla', action: 'reduction',
  terms, termsHash: 'a'.repeat(64), status: 'pending-approval',
  proposal: { source: 'verified-testnet-operator', summary: 'Reduce the recorded SaucerSwap position by the exact liquidity.' },
  scores: { output: { expectedNet: -1.123379 } }, verdict: { status: 'APPROVE', reason: 'WITHIN_MANDATE' },
  quant: { sha256: 'b'.repeat(64), commit: 'c'.repeat(40) }, approval: null, submission: null, receipt: null,
  expiresAt: '2030-01-01T00:00:00.000Z', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...overrides });

async function mock(page, options = {}) {
  const state = { decision: decision(options.decision), posts: [] };
  await page.route('**/api/vault**', (route) => route.fulfill({ json: { vault: {
    live: true, network: 'hedera:testnet', vault, address: vaultAddress, block: '43899380', owner, ownerAddress: account,
    executor: '0x101fd4c684bc79cd8d132643db00ccb9aadd1ef2', withdrawOnly: false, liquidity: '0',
    capabilities: { deposit: true, pause: true, reductions: true, rangeChanges: true, mandateReadback: true },
    mandate: { autoReduce: true, maxReductionBps: 6000, expiry: 1893456000 }, mandateStatus: 'active',
    assets: [{ id: '0.0.11721057', symbol: 'mmrUSDC', decimals: 6, balance: '1000000', address: '0x0000000000000000000000000000000000b2d961' },
      { id: '0.0.11721058', symbol: 'mmrUSD', decimals: 6, balance: '1000000', address: '0x0000000000000000000000000000000000b2d962' }] },
    timeline: [] } }));
  await page.route('**/api/desk/decisions**', async (route) => {
    if (route.request().method() === 'POST') {
      state.posts.push(JSON.parse(route.request().postData() ?? '{}'));
      state.decision = decision({ ...options.decision, status: 'approved', approval: { transactionId: hash, verified: true } });
      return route.fulfill({ json: { status: 'ok', owner, decision: state.decision } });
    }
    return route.fulfill({ json: { status: 'ok', owner, decision: state.decision } });
  });
  await page.route('**/api/receipt?id=*', (route) => route.fulfill({ json: { status: options.receipt ?? 'success',
    link: `https://hashscan.io/testnet/transaction/${hash}` } }));
  await page.addInitScript(({ owner, hash, reject }) => {
    window.testWalletSubmissions = [];
    window.ethereum = {
      async request({ method, params }) {
        if (method === 'eth_chainId') return '0x128';
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [owner];
        if (method === 'eth_sendTransaction') {
          if (reject) { const error = new Error('User rejected'); error.code = 4001; throw error; }
          window.testWalletSubmissions.push(params[0]);
          return hash;
        }
        throw new Error('Unexpected action ' + method);
      },
    };
  }, { owner: options.wallet ?? account, hash, reject: options.reject });
  return state;
}

async function connect(page) {
  await page.getByRole('button', { name: 'Connect wallet' }).click();
  await page.getByRole('button', { name: 'Browser wallet' }).click();
  await expect(page.getByRole('button', { name: /Disconnect/ })).toBeVisible();
}

test('owner approves the exact decision terms and reload shows the confirmed state', async ({ page }) => {
  const state = await mock(page);
  await page.goto(`/vault?decision=desk:dec-1&owner=${owner}&vault=${vault}`);
  await expect(page.getByTestId('decision-approval')).toContainText('Reduce the recorded SaucerSwap position');
  await expect(page.getByText('0.000001 mmrUSDC / 0.000001 mmrUSD')).toBeVisible();
  await expect(page.getByText('Terms hash', { exact: true })).toBeHidden();
  await expect(page.getByTestId('approve-decision')).toBeDisabled();
  expect(new URL(page.url()).pathname).toBe('/desk');
  expect(new URL(page.url()).searchParams.get('manage')).toBe('vault');
  await connect(page);
  await page.getByTestId('approve-decision').click();
  await expect(page.getByText('Owner approval recorded for the exact decision terms.')).toBeVisible();
  await expect(page.getByTestId('decision-approval')).toContainText('approved');
  const [submission] = await page.evaluate(() => window.testWalletSubmissions);
  expect(submission.to).toBe(vaultAddress);
  expect(submission.data).toBe(abi.encodeFunctionData('approveReduction', [7n, { serial: 493n, liquidity: 3000000000n, amount0Min: 1n, amount1Min: 1n, deadline: 1893456000n }]));
  expect(state.posts[0]).toMatchObject({ intent: 'approve', id: 'desk:dec-1', termsHash: 'a'.repeat(64), transactionId: hash });
  await page.reload();
  await expect(page.getByTestId('decision-approval')).toContainText('approved');
  await expect(page.getByTestId('approve-decision')).toHaveCount(0);
});

test('a wrong owner cannot approve and a rejected signature leaves the authoritative state pending', async ({ page }) => {
  const state = await mock(page, { wallet: '0x' + '1'.repeat(40), reject: true });
  await page.goto(`/vault?decision=desk:dec-1&owner=${owner}&vault=${vault}`);
  await connect(page);
  await expect(page.getByTestId('approve-decision')).toBeDisabled();
  await expect(page.getByText(/This wallet can view the dashboard/)).toBeVisible();
  expect(state.posts).toHaveLength(0);

  const second = await mock(page, { reject: true });
  await page.goto(`/vault?decision=desk:dec-1&owner=${owner}&vault=${vault}`);
  await connect(page);
  await page.getByTestId('approve-decision').click();
  await expect(page.getByText('You declined the wallet request.')).toBeVisible();
  await expect(page.getByTestId('decision-approval')).toContainText('pending-approval');
  expect(second.posts).toHaveLength(0);
});

test('a reload during submission restores pending state without a second submit control', async ({ page }) => {
  await mock(page, { decision: { status: 'submitted', approval: { transactionId: hash, verified: true },
    submission: { transactionId: '0.0.1@4.4' } } });
  await page.goto(`/vault?decision=desk:dec-1&owner=${owner}&vault=${vault}`);
  await expect(page.getByTestId('decision-approval')).toContainText('submitted');
  await expect(page.getByTestId('decision-approval')).toContainText('receipt is not final yet');
  await expect(page.getByTestId('approve-decision')).toHaveCount(0);
});

test('a vetoed or expired decision exposes no submission control', async ({ page }) => {
  await mock(page, { decision: { status: 'vetoed', verdict: { status: 'VETO', reason: 'MANDATE_SIZE_LIMIT' } } });
  await page.goto(`/vault?decision=desk:dec-1&owner=${owner}&vault=${vault}`);
  await expect(page.getByTestId('approve-decision')).toHaveCount(0);
  await expect(page.getByText(/No submission is allowed/)).toBeVisible();
});

test('an expired decision and a disconnected wallet cannot approve', async ({ page }) => {
  const state = await mock(page, { decision: { expiresAt: '2020-01-01T00:00:00.000Z', expired: true } });
  await page.goto(`/vault?decision=desk:dec-1&owner=${owner}&vault=${vault}`);
  await connect(page);
  await expect(page.getByTestId('approve-decision')).toBeDisabled();
  await page.getByRole('button', { name: /Disconnect/ }).click();
  await expect(page.getByTestId('approve-decision')).toBeDisabled();
  expect(state.posts).toHaveLength(0);
});

test('an approval survives reload before the backend records it', async ({ page }) => {
  const state = await mock(page);
  await page.addInitScript(({ hash }) => localStorage.setItem('makermind.decision-approval:desk:dec-1', hash), { hash });
  await page.goto(`/vault?decision=desk:dec-1&owner=${owner}&vault=${vault}`);
  await expect(page.getByTestId('approve-decision')).toHaveText('Check approval receipt');
  await page.getByTestId('approve-decision').click();
  await expect(page.getByTestId('decision-approval')).toContainText('approved');
  expect(state.posts[0]).toMatchObject({ intent: 'approve', transactionId: hash });
  expect(await page.evaluate(() => window.testWalletSubmissions)).toEqual([]);
});

test('a decision for another vault cannot prompt the connected owner to sign', async ({ page }) => {
  await mock(page, { decision: { vault: '0.0.987' } });
  await page.goto(`/vault?decision=desk:dec-1&owner=${owner}&vault=${vault}`);
  await connect(page);
  await expect(page.getByTestId('approve-decision')).toBeDisabled();
  await expect(page.getByTestId('reject-decision')).toBeDisabled();
});
