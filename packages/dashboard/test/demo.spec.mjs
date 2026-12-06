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
const live = {
  status: 'hold',
  rwa: { status: 'hold', summary: 'The testnet price is outside the allowed gap.' },
  decision: {
    decisionId: `desk:${'a'.repeat(64)}`, createdAt: '2026-12-05T13:00:00.000Z', expiresAt: '2026-12-05T13:05:00.000Z',
    outcome: 'HOLD', reasonedOutcome: 'Jev selected HOLD; the price gap exceeds the limit.',
    inputs: {
      reference: { status: 'live', mapping: 'benchmark', quote: { bid: '407.269' }, equityReference: { mid: '405.33', observedAt: '2026-12-04T21:00:00Z' },
        conversion: { mid: '1.0' }, provider: { block: '131024127', size: '0.001 TSLA' },
        marketObservationAt: '2026-12-04T21:00:00.000Z', session: { label: 'US regular session closed' }, ageSeconds: 57_600 },
      quote: { size: { input: '0.001 TSLA' }, output: { formatted: '0.133682' }, minimumOut: { formatted: '0.133013' },
        feeTier: 3000, block: { number: '1', timestamp: '2026-12-05T13:00:00.000Z' }, quoter: `0x${'4'.repeat(40)}`, price: '133.68' },
    },
    models: { agreement: 1, quorum: true, failures: [], votes: [
      { id: 'jev', label: 'Jev 1.14', model: 'jev-1.14', choice: 'HOLD', confidence: 0.97, executeProbability: 0.07, latencyMs: 330 },
      { id: 'luna', label: 'Luna Decision', model: 'gpt-6-luna-decision', choice: 'HOLD', confidence: 1, executeProbability: 0, latencyMs: 350 },
      { id: 'gemini', label: 'Gemini Decision', model: 'gemini-decision-1', choice: 'HOLD', confidence: 0.97, executeProbability: 0.04, latencyMs: 440 },
    ] },
    risk: { verdict: 'APPROVE', reason: 'HOLD needs no on-chain action.', checks: [
      { id: 'market-session', pass: false, observed: 'closed' }, { id: 'reference-age', pass: false, observed: 57_600 },
    ] },
    riskOfficer: { status: 'VETO', reason: 'RISK_OFFICER_VETO: the reviewer rejected the exact action on the closed-market snapshot.',
      stateDigest: 'c'.repeat(64), model: { id: 'risk-officer-gemini', model: 'gemini-decision-1', verdict: 'VETO',
        confidence: 0.66, evidenceMatch: 0.92, executionSafe: 0.44, policyBreach: 0.35 } },
    candidates: [{ id: 'HOLD', description: 'Keep custody unchanged.', eligible: true, score: '0', reason: null },
      { id: 'SELL_TSLA_0.001', description: 'Sell the quoted size.', eligible: false, score: '-271648', reason: 'MARK_DIVERGENCE' }],
    selected: { id: 'HOLD' },
    gate: { allowed: false, reason: 'MARK_DIVERGENCE', divergenceBps: '6701', checks: { maxDivergenceBps: 100 } },
    market: { session: { label: 'US regular session closed' } },
  },
  cases: [{ id: 'current', label: 'Current provider response', allowed: false, reason: 'MARK_DIVERGENCE', synthetic: false },
    { id: 'stale', label: 'Stale reference feed', allowed: false, reason: 'REFERENCE_AGE', synthetic: true }],
  hedera: { status: 'live', positions: [{ serial: '530', transaction: hash, inRange: true }] },
  evidence: { hederaPosition: `https://hashscan.io/testnet/transaction/${hash}`,
    hederaVault: 'https://hashscan.io/testnet/contract/0.0.11721194',
    robinhoodMint: 'https://explorer.testnet.chain.robinhood.com/tx/mint',
    robinhoodNft: 'https://explorer.testnet.chain.robinhood.com/token/nft',
    benchmark: 'https://github.com/r0bops/MakerMind/blob/develop/docs/evidence/decision-model-benchmark.json',
    riskOfficerVeto: 'https://github.com/r0bops/MakerMind/blob/develop/docs/evidence/risk-officer-veto-2026-12-05.json' },
};

test('judges can retry a read-only Uniswap collection and inspect its block', async ({ page }) => {
  await page.route('**/api/desk/demo', route => route.fulfill({ json: proof }));
  let requests = 0;
  await page.route('**/api/desk/demo/uniswap', route => ++requests === 1
    ? route.fulfill({ status: 503, json: { error: 'RPC unavailable' } })
    : route.fulfill({ json: { block: '161016101', at: '2026-12-05T12:00:00Z', fees: { usdg: '0', tsla: '0.0001' } } }));
  await page.goto('/demo#uniswap');
  const preview = page.getByRole('region', { name: 'Preview fee collection' });
  const button = preview.getByRole('button', { name: 'Check collectible fees' });
  await button.click();
  await expect(preview.getByRole('alert')).toContainText('Try again');
  await button.click();
  await expect(preview.getByRole('status')).toContainText('0 USDG and 0.0001 TSLA collectible');
  await expect(preview.getByRole('link', { name: 'Block 161016101' })).toHaveAttribute('href',
    'https://explorer.testnet.chain.robinhood.com/block/161016101');
});

test('judges reach the receipt walkthrough and can verify a swap without signing', async ({ page }) => {
  await page.route('**/api/desk/demo', (route) => route.fulfill({
    json: new URL(route.request().url()).searchParams.has('hash')
      ? { mode: 'testnet', trade: proof.trade, verdict: 'HOLD', reason: 'No independent reference price.' }
      : proof,
  }));
  await page.route('**/api/desk/demo?hash=**', (route) => route.fulfill({
    json: { mode: 'testnet', trade: proof.trade, verdict: 'HOLD', reason: 'No independent reference price.' },
  }));
  await page.goto('/desk?view=funded');
  await page.getByRole('link', { name: 'Testnet walkthrough' }).click();
  await expect(page.getByRole('heading', { name: 'Agents cut a liquidity position and settled it on Hedera' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Reduction receipt' })).toHaveAttribute('href', proof.settlement.url);
  await page.getByText('Verify another testnet swap', { exact: true }).click();
  await page.getByLabel('Hedera transaction hash').fill(`https://hashscan.io/testnet/transaction/${hash}`);
  await page.getByRole('button', { name: 'Verify swap' }).click();
  await expect(page.locator('details').filter({ has: page.getByLabel('Hedera transaction hash') }).getByRole('status')).toContainText('HOLD · Preview');
});

test('the desk shows the after-hours quote, model votes and risk verdict on its live decision tab', async ({ page }) => {
  await page.route('**/api/desk/live-decision*', route => route.fulfill({ json: live }));
  await page.goto('/desk');
  await page.getByRole('tab', { name: 'Live decision', exact: true }).click();
  await expect(page).toHaveURL(/view=live-decision/);
  await expect(page.getByRole('heading', { name: 'TSLA / USDG market decision' })).toBeVisible();
  await expect(page.getByText('407.269 USDG / TSLA', { exact: true })).toBeVisible();
  await expect(page.getByText('0.001 TSLA → 0.133682 USDG')).toBeVisible();
  await expect(page.locator('#live-decision').getByText('MARK_DIVERGENCE').first()).toBeVisible();
  await expect(page.locator('#live-decision').getByText('Jev 1.14')).toBeVisible();
  await expect(page.locator('#live-decision').getByText('Luna Decision')).toBeVisible();
  await expect(page.locator('#live-decision').getByText('Gemini Decision')).toBeVisible();
  await expect(page.getByText('Independent risk check')).toBeVisible();
  await expect(page.getByText('No transaction', { exact: true })).toBeVisible();
  await expect(page.getByText('Deterministic gate for HOLD · APPROVE')).toBeVisible();
  await expect(page.getByText(/Funds stayed in place because the market policy blocked execution/)).toContainText('MARK_DIVERGENCE');
  await expect(page.getByTestId('risk-officer')).toContainText('gemini-decision-1');
  await expect(page.getByTestId('risk-officer')).toContainText('VETO');
  await expect(page.getByTestId('risk-officer-review')).toContainText('Exact evidence match');
  await page.getByText('Why the Risk Officer escalated a passing proposal').click();
  await expect(page.getByText(/Gemini chose APPROVE and rated execution safety at 48.1%/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Inspect the model response and Quant inputs' }))
    .toHaveAttribute('href', /risk-officer-escalation-2026-12-06\.json$/);
  await expect(page.getByRole('link', { name: 'Risk Officer veto replay' }))
    .toHaveAttribute('href', 'https://github.com/r0bops/MakerMind/blob/develop/docs/evidence/risk-officer-veto-2026-12-05.json');
  await expect(page.getByRole('link', { name: 'Hedera position #530 mint', exact: true }))
    .toHaveAttribute('href', `https://hashscan.io/testnet/transaction/${hash}`);
  await page.reload();
  await expect(page.getByText('After-hours token benchmark · Robinhood Chain mainnet')).toBeVisible();
});

test('the walkthrough links to the desk and shows recorded receipts without running inference', async ({ page }) => {
  let inferences = 0;
  await page.route('**/api/desk/live-decision*', route => { inferences++; return route.fulfill({ json: live }); });
  await page.route('**/api/desk/demo', route => route.fulfill({ json: proof }));
  await page.goto('/demo');
  await expect(page.getByRole('link', { name: 'Live decision' })).toHaveAttribute('href', '/desk?view=live-decision');
  await expect(page.getByRole('link', { name: 'Reduction receipt' })).toHaveAttribute('href', proof.settlement.url);
  await expect(page.getByRole('heading', { name: 'Agent decision on the Hedera position' })).toBeVisible();
  await expect(page.getByText('Recorded decision · Hedera testnet position #530')).toBeVisible();
  await expect(page.getByText('0.99985000 USDC/USD')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Hedera proposal (HCS)' }))
    .toHaveAttribute('href', 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/14');
  await expect(page.getByRole('link', { name: 'Hedera risk verdict (HCS)' }))
    .toHaveAttribute('href', 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/15');
  await expect(page.getByRole('link', { name: '0.5 mmrUSDC trader swap' }))
    .toHaveAttribute('href', /^https:\/\/hashscan\.io\/testnet\/transaction\/0x[0-9a-f]{64}$/);
  await expect(page.getByRole('link', { name: 'Depeg replay' })).toHaveAttribute('href', '/desk?mode=depeg');
  await expect(page.getByRole('link', { name: 'HIMS replay' })).toHaveAttribute('href', '/desk?mode=hims');
  expect(inferences).toBe(0);
});

test('the narrow desk can retry the live market check', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let attempts = 0;
  await page.route('**/api/desk/live-decision*', route => ++attempts === 1
    ? route.fulfill({ status: 503, json: { error: 'Worker temporarily unavailable' } })
    : route.fulfill({ json: live }));
  await page.goto('/desk?view=live-decision');
  const panel = page.locator('#live-decision');
  await expect(panel.getByRole('alert')).toContainText('Worker temporarily unavailable');
  await panel.getByRole('button', { name: 'Retry market check' }).click();
  await expect(panel.getByText('407.269 USDG / TSLA', { exact: true })).toBeVisible();
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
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
