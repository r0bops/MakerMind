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
  rwa: { status: 'hold', summary: 'The equity market is closed. No action is permitted.' },
  decision: {
    decisionId: `desk:${'a'.repeat(64)}`, createdAt: '2026-12-05T13:00:00.000Z', expiresAt: '2026-12-05T13:05:00.000Z',
    outcome: 'HOLD', reasonedOutcome: 'Jev selected HOLD; the market is closed.',
    inputs: {
      reference: { status: 'closed', mapping: 'benchmark', quote: { mid: '405.33', bid: '405.31', ask: '405.35' },
        conversion: { mid: '1.0' }, provider: { generatedAt: '2026-12-05T13:00:00.000Z' },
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
      { id: 'SELL_TSLA_0.001', description: 'Sell the quoted size.', eligible: false, score: '-271648', reason: 'MARKET_CLOSED' }],
    selected: { id: 'HOLD' },
    gate: { allowed: false, reason: 'MARKET_CLOSED', divergenceBps: '6701', checks: { maxDivergenceBps: 100 } },
    market: { session: { label: 'US regular session closed' } },
  },
  cases: [{ id: 'current', label: 'Current provider response', allowed: false, reason: 'MARKET_CLOSED', synthetic: false },
    { id: 'stale', label: 'Stale reference feed', allowed: false, reason: 'REFERENCE_AGE', synthetic: true }],
  hedera: { status: 'live', positions: [{ serial: '530', transaction: hash, inRange: true }] },
  hederaDecision: {
    decisionId: `desk:${'b'.repeat(64)}`, capturedAt: '2026-12-05T13:45:00.000Z', outcome: 'ESCALATE',
    reasonedOutcome: 'ESCALATE. The models did not agree on a supported reduction.',
    market: { id: 'hedera-testnet-mmr-stable-v1' }, block: { number: '43964523', timestamp: '1796478291' },
    reference: { price: '0.99985000' }, pool: { price: '0.97827423', divergenceBps: 215 },
    position: { serial: '530', amounts: ['4.525154', '4.872416'], inRange: true, liquidity: '226231396', transaction: hash },
    vault: { id: '0.0.11721194', owner: '0.0.11720073', executor: '0.0.11719995' },
    qualification: { policy: { maxDivergenceBps: 300 }, executionReason: 'HEARTBEAT_INACTIVE' },
    models: { agreement: 0.33, votes: [
      { id: 'jev', label: 'Jev 1.14', model: 'jev-1.14', choice: 'HOLD', confidence: 0.29, executeProbability: 0.67 },
      { id: 'luna', label: 'Luna Decision', model: 'gpt-6-luna-decision', choice: 'ESCALATE', confidence: 0.76, executeProbability: 0.75 },
      { id: 'gemini', label: 'Gemini Decision', model: 'gemini-decision-1', choice: 'ESCALATE', confidence: 0.63, executeProbability: 0.85 },
    ] },
    rejected: [{ id: 'REDUCE_25', score: '-24409' }],
    risk: { reason: 'The models did not agree on a supported reduction.' },
    hcs: { proposal: 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/14',
      verdict: 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/15' },
    traderSwap: { url: `https://hashscan.io/testnet/transaction/${hash}`, input: '0.5 mmrUSDC', output: '0.487947 mmrUSD' },
  },
  evidence: { hederaPosition: `https://hashscan.io/testnet/transaction/${hash}`,
    hederaVault: 'https://hashscan.io/testnet/contract/0.0.11721194',
    robinhoodMint: 'https://explorer.testnet.chain.robinhood.com/tx/mint',
    robinhoodNft: 'https://explorer.testnet.chain.robinhood.com/token/nft',
    benchmark: 'https://github.com/r0bops/MakerMind/blob/develop/docs/evidence/decision-model-benchmark.json',
    riskOfficerVeto: 'https://github.com/r0bops/MakerMind/blob/develop/docs/evidence/risk-officer-veto-2026-12-05.json' },
};

test('judges reach the receipt walkthrough and can verify a swap without signing', async ({ page }) => {
  await page.route('**/api/desk/demo', (route) => route.fulfill({
    json: new URL(route.request().url()).searchParams.has('hash')
      ? { mode: 'testnet', trade: proof.trade, verdict: 'HOLD', reason: 'No independent reference price.' }
      : proof,
  }));
  await page.route('**/api/desk/demo/decision*', (route) => route.fulfill({ json: live }));
  await page.route('**/api/desk/demo?hash=**', (route) => route.fulfill({
    json: { mode: 'testnet', trade: proof.trade, verdict: 'HOLD', reason: 'No independent reference price.' },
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

test('the judge sees the live reference, model votes, risk verdict and receipts on one screen', async ({ page }) => {
  await page.route('**/api/desk/demo/decision*', (route) => route.fulfill({ json: live }));
  await page.route('**/api/desk/demo', (route) => route.fulfill({ json: proof }));
  await page.goto('/demo');
  await expect(page.getByRole('heading', { name: 'Price → decision → receipts' })).toBeVisible();
  await expect(page.getByText('405.33 USDG / TSLA')).toBeVisible();
  await expect(page.getByText('0.001 TSLA → 0.133682 USDG')).toBeVisible();
  await expect(page.locator('#live-decision').getByText('MARKET_CLOSED').first()).toBeVisible();
  await expect(page.locator('#live-decision').getByText('Jev 1.14')).toBeVisible();
  await expect(page.locator('#live-decision').getByText('Luna Decision')).toBeVisible();
  await expect(page.locator('#live-decision').getByText('Gemini Decision')).toBeVisible();
  await expect(page.getByText('Independent risk check')).toBeVisible();
  await expect(page.getByTestId('risk-officer')).toContainText('gemini-decision-1');
  await expect(page.getByTestId('risk-officer')).toContainText('VETO');
  await expect(page.getByTestId('risk-officer-review')).toContainText('Exact evidence match');
  await expect(page.getByRole('link', { name: 'Risk Officer veto replay' }))
    .toHaveAttribute('href', 'https://github.com/r0bops/MakerMind/blob/develop/docs/evidence/risk-officer-veto-2026-12-05.json');
  await expect(page.getByRole('link', { name: 'Hedera position #530 mint' }))
    .toHaveAttribute('href', `https://hashscan.io/testnet/transaction/${hash}`);
  await expect(page.getByRole('link', { name: 'Reduction receipt' })).toHaveAttribute('href', proof.settlement.url);
  await expect(page.getByRole('heading', { name: 'Agent decision on the Hedera position' })).toBeVisible();
  await expect(page.getByText('0.99985000 USDC/USD')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Hedera proposal (HCS)' }))
    .toHaveAttribute('href', 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/14');
  await expect(page.getByRole('link', { name: 'Hedera risk verdict (HCS)' }))
    .toHaveAttribute('href', 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/15');
  await expect(page.getByRole('link', { name: '0.5 mmrUSDC trader swap' }))
    .toHaveAttribute('href', `https://hashscan.io/testnet/transaction/${hash}`);
  await expect(page.getByRole('link', { name: 'Depeg replay' })).toHaveAttribute('href', '/desk?mode=depeg');
  await expect(page.getByRole('link', { name: 'HIMS replay' })).toHaveAttribute('href', '/desk?mode=hims');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Price → decision → receipts' })).toBeVisible();
  await expect(page.getByText('405.33 USDG / TSLA')).toBeVisible();
});

test('the wallet-free demo stays usable on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/desk/demo/decision*', (route) => route.fulfill({ json: live }));
  await page.route('**/api/desk/demo', (route) => route.fulfill({ json: proof }));
  await page.goto('/demo');
  await expect(page.getByRole('heading', { name: 'Price → decision → receipts' })).toBeVisible();
  await expect(page.getByText('405.33 USDG / TSLA')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Reduction receipt' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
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

const traderWallet = '0xb91096fb0bd1ebcc9c11290cbad317956e38e889';
const traderDeadline = Math.floor(Date.now() / 1000) + 120;
const traderPlan = {
  status: 'ready', account: '0.0.11721056', wallet: traderWallet, pool: '0.0.11721059',
  quote: '0.487391', minimum: '0.477643', quoteRay: '487391', minimumRay: '477643', deadline: traderDeadline,
  action: { kind: 'swap', label: 'Swap 0.5 mmrUSDC', to: '0x0000000000000000000000000000000000159398',
    data: '0x0123', gas: '0x27ac40' },
};

function traderWalletMock({ balance = signerBalance, gas = gasPrice } = {}) {
  return ({ trader, tx, signerBalance: localBalance, gasPrice: localGas, rejectSend }) => {
    window.ethereum = { request: async ({ method, params }) => {
      if (method === 'eth_chainId') return '0x128';
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [trader];
      if (method === 'eth_gasPrice') return localGas;
      if (method === 'eth_getBalance') return localBalance;
      if (method === 'eth_getBlockByNumber') return { timestamp: `0x${Math.floor(Date.now() / 1000).toString(16)}` };
      if (method === 'eth_sendTransaction') {
        if (rejectSend) throw new Error('Relay rejected the transaction.');
        window.demoSigned = params[0];
        return tx;
      }
    } };
  };
}

async function routeTrader(page, plan = traderPlan) {
  await page.route('**/api/desk/demo/trader', (route) => route.fulfill({ json: plan }));
}

test('the trader reviews a capped swap, pays a fresh bounded fee and opens the receipt', async ({ page }) => {
  await routeTrader(page);
  await page.route('**/api/receipt?**', (route) => route.fulfill({ json: { status: 'success' } }));
  await page.route('**/api/desk/demo', (route) => route.fulfill({ json: proof }));
  await page.route('**/api/desk/demo?hash=**', (route) => route.fulfill({
    json: { mode: 'testnet', trade: proof.trade, verdict: 'HOLD', reason: 'No independent reference price.',
      currentVault: { status: 'empty', vault: funding.vault, asOf: { block: '43899637', at: '2026-12-05T12:00:00.000Z' }, positions: [] } },
  }));
  await page.addInitScript(traderWalletMock(), {
    trader: traderWallet, tx: hash, signerBalance, gasPrice,
  });
  await page.goto('/demo/trader');
  await expect(page.getByText('0.477643 mmrUSD')).toBeVisible();
  await page.getByRole('button', { name: 'Connect trader wallet' }).click();
  await page.getByRole('button', { name: 'Review in MetaMask' }).click();
  await page.waitForFunction(() => window.demoSigned !== undefined);
  expect(await page.evaluate(() => window.demoSigned)).toEqual({
    from: traderWallet, to: traderPlan.action.to, data: traderPlan.action.data, gas: traderPlan.action.gas,
    value: '0x0', maxFeePerGas: gasPrice, maxPriorityFeePerGas: '0x0',
  });
  await page.getByRole('link', { name: 'Review the verified swap and risk preview' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'HOLD · Preview' })).toBeVisible();
  await expect(page.getByText('The vault has no active position in this pool.')).toBeVisible();
  await expect(page.getByText('43899637')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Fund this vault' })).toHaveAttribute('href', '/demo/funding');
});

test('the trader refuses low HBAR and a changed quote without submitting', async ({ page }) => {
  let current = traderPlan;
  await page.route('**/api/desk/demo/trader', (route) => route.fulfill({ json: current }));
  await page.addInitScript(traderWalletMock({ balance: '0x1' }), {
    trader: traderWallet, tx: hash, signerBalance: '0x1', gasPrice,
  });
  await page.goto('/demo/trader');
  await page.getByRole('button', { name: 'Connect trader wallet' }).click();
  await page.getByRole('button', { name: 'Review in MetaMask' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'requires up to' })).toBeVisible();
  expect(await page.evaluate(() => window.demoSigned)).toBeUndefined();

  current = { ...traderPlan, quoteRay: '477643', minimumRay: '468090', quote: '0.477643' };
  await page.getByRole('button', { name: 'Review in MetaMask' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'swap quote changed' })).toBeVisible();
  expect(await page.evaluate(() => window.demoSigned)).toBeUndefined();
});

test('the trader reports a wallet or relay rejection without a pending hash', async ({ page }) => {
  await routeTrader(page);
  await page.addInitScript(traderWalletMock(), {
    trader: traderWallet, tx: hash, signerBalance, gasPrice, rejectSend: true,
  });
  await page.goto('/demo/trader');
  await page.getByRole('button', { name: 'Connect trader wallet' }).click();
  await page.getByRole('button', { name: 'Review in MetaMask' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'wallet or Hedera relay rejected the swap' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Trader transaction' })).toHaveCount(0);
});

test('the trader keeps a returned hash across reload and does not resubmit during Mirror lag', async ({ page }) => {
  await routeTrader(page);
  await page.route('**/api/receipt?**', (route) => route.fulfill({ json: { status: 'pending' } }));
  await page.addInitScript(({ tx }) => {
    localStorage.setItem('makermind.hedera.demo-trade', JSON.stringify({ hash: tx, kind: 'swap' }));
  }, { tx: hash });
  await page.addInitScript(traderWalletMock(), {
    trader: traderWallet, tx: hash, signerBalance, gasPrice,
  });
  await page.goto('/demo/trader');
  await expect(page.getByRole('link', { name: 'Trader transaction' })).toHaveAttribute('href', `https://hashscan.io/testnet/transaction/${hash}`);
  await expect(page.getByRole('button', { name: 'Review in MetaMask' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Check receipt' }).click();
  await expect(page.getByRole('link', { name: 'Trader transaction' })).toBeVisible();
  expect(await page.evaluate(() => window.demoSigned)).toBeUndefined();
});
