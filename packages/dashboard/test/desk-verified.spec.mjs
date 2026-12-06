import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { buildFundedDesk } from '../../decision/funded-desk.mjs';

const position = JSON.parse(readFileSync(new URL('./fixtures/robinhood-position.json', import.meta.url), 'utf8'));
const saucerswap = JSON.parse(readFileSync(new URL('./fixtures/saucerswap-position.json', import.meta.url), 'utf8'));
const now = new Date().toISOString();
const event = (id, at, type, actor, decisionId, payload, extra = {}) => ({
  id, at, type, actor, decisionId, owner: '0.0.11720073', network: 'hedera:testnet',
  source: 'hedera-mirror-node', payload, ...extra,
});
const events = [
  event('decision-1:proposal', '2026-12-04T12:00:00.000Z', 'proposal', 'Analyst', 'decision-1', { action: 'reduction', task: 'Reduce USDG/TSLA by 60%' },
    { txUrl: 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/11' }),
  event('decision-1:score', '2026-12-04T12:00:01.000Z', 'score', 'Quant engine', 'decision-1', { action: 'reduce-60', score: '0.004489 USDG vs hold' }),
  event('decision-1:risk', '2026-12-04T12:00:02.000Z', 'risk.verdict', 'Risk Officer', 'decision-1', { status: 'APPROVE', action: 'reduce-60', reason: 'WITHIN_MANDATE' }),
  event('x402:tx1', '2026-12-04T12:00:03.000Z', 'payment.settled', 'Analyst', 'x402:tx1', { amount: '0.005', asset: 'HBAR', resource: 'volatility' },
    { txUrl: 'https://hashscan.io/testnet/transaction/tx1' }),
  event('decision-1:receipt', '2026-12-04T12:00:04.000Z', 'execution.receipt', 'Executor', 'decision-1', { status: 'SUCCESS', amount: '60%', asset: 'liquidity' },
    { txUrl: 'https://hashscan.io/testnet/transaction/tx2' }),
];

function snapshot(overrides = {}) {
  return {
    schemaVersion: 1, verified: true, owner: '0.0.11720073', vault: '0.0.11722277', network: 'hedera:testnet',
    observedAt: now, asset: { id: 'nvda', pair: 'mNVDA / mUSD' }, position,
    source: {
      chain: { status: 'live', source: 'desk-chain', observedAt: now },
      exposure: { status: 'live', source: 'owner-exposure-ledger', observedAt: now },
      shifts: { status: 'live', source: 'venue-settlement-journal', observedAt: now },
      scoring: { status: 'verified', source: 'quant-scoring', observedAt: now },
      vault: { status: 'live', source: 'hedera-testnet-vault-read', observedAt: now },
    },
    chain: { at: Date.now(), servedAt: now, pool: { volume1h: 1 }, messages: { count: 12 }, decisions: { count: 11 }, robinhoodPosition: position },
    exposure: { status: 'live', owner: '0.0.11720073', source: 'owner-exposure-ledger', observedAt: now,
      capacity: '100000000', used: '45000000', available: '55000000', reserved: '15000000', settled: '30000000', released: '5000000',
      valuation: 'valuation:1', validUntil: '2026-12-05T12:00:00.000Z',
      entries: [{ id: 'hed1', venue: 'saucerswap', kind: 'position', state: 'reserved', amount: '15000000', originalAmount: '15000000', transactionId: null },
        { id: 'live1', venue: 'robinhood-testnet:uniswap-v4', kind: 'position', state: 'live', amount: '30000000', originalAmount: '30000000', transactionId: '0xabc' }] },
    shifts: { status: 'live', owner: '0.0.11720073', source: 'venue-settlement-journal', observedAt: now,
      recenter: { venue: 'SaucerSwap V2 → Robinhood Chain Uniswap V4', source: 'recorded planner fixture',
        recenter: { expectedGainUsd: '1250000', totalCostUsd: '1870000', status: 'DECLINED', reason: 'COST_EXCEEDS_EXPECTED_GAIN' } },
      shifts: [{ at: now, sourceTx: '0x' + '1'.repeat(64), destinationTx: '0x' + '2'.repeat(64), exposure: '15000000', tokenId: '1103185',
        hcs: { topic: '0.0.11720113', sequence: '12' },
        sourceUrl: 'https://hashscan.io/testnet/transaction/' + '0x' + '1'.repeat(64),
        destinationUrl: 'https://explorer.testnet.chain.robinhood.com/tx/' + '0x' + '2'.repeat(64),
        hcsUrl: 'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/12' }] },
    scoring: { version: 'quant-scoring-v1', files: ['quant-scoring.mjs'], sha256: 'a'.repeat(64), commit: 'b'.repeat(40),
      verified: true, recorded: { sha256: 'a'.repeat(64) }, scores: { output: { expectedNet: -1.123379 } }, verifyCommand: 'npm run verify:scoring --prefix packages/decision' },
    vaultState: { live: true, network: 'hedera:testnet', vault: '0.0.11722277', owner: '0.0.11720073', block: '43899380',
      executor: '0x101fd4c684bc79cd8d132643db00ccb9aadd1ef2', withdrawOnly: false, mandateStatus: 'active',
      capabilities: { deposit: true, pause: true, reductions: true, rangeChanges: true, mandateReadback: true },
      mandate: { autoReduce: true, autoRangeChange: true, maxReductionBps: 6000, tickFloor: -600, tickCeiling: 600, maxHbarFee: '200000000', maxActionsPerDay: 2, expiry: 1797000000 } },
    ...overrides,
  };
}

async function mockVerified(page, body = snapshot()) {
  await page.route('**/api/desk/verified**', (route) => route.fulfill({ json: body }));
  await page.route('**/api/desk/market**', (route) => route.fulfill({ json: { asset: new URL(route.request().url()).searchParams.get('asset'), live: true, price: 190.5,
    at: Date.now() - 60_000, hourlyVol: 0.012, closes: Array.from({ length: 80 }, (_, index) => [Date.now() - (80 - index) * 60_000, 190 + Math.sin(index / 7) * 2]) } }));
  await page.route('**/api/desk/chain**', (route) => route.fulfill({ json: body.chain }));
  await page.route('**/api/events?**', (route) => route.fulfill({ status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' },
    body: `event: stream-status\ndata: ${JSON.stringify({ source: 'hedera-mirror-node', owner: body.owner, vault: body.vault,
      network: 'hedera:testnet', observedAt: now, budget: { limit: '0.025', settled: '0.005' },
      producers: { agents: 'polling', trail: 'polling', x402: 'polling', bridge: 'pending' } })}\n\n` +
      events.map((item) => `event: market-event\ndata: ${JSON.stringify(item)}\n\n`).join('') }));

  await page.route('**/api/desk/decisions**', (route) => route.fulfill({ json: { status: 'ok', owner: body.owner, decisions: [] } }));
}

test('funding entry shows the Sepolia LP alongside the other funded positions without starting simulation', async ({ page }) => {
  const body = snapshot();
  const ethereum = {
    status: 'live', source: 'rpc', asOf: { block: '12281587' },
    network: { name: 'Ethereum Sepolia', chainId: '11155111' },
    position: { tokenId: '235356', feeTier: '0.05%' },
    amounts: [
      { label: 'Pool test USDC', address: '0x768f42455a2d082e23ceef7d51e5787c82d67a39', formatted: '0.1' },
      { label: 'WETH', address: '0xfff9976782d46cc05630d1f6ebab18b2324d6b14', formatted: '0.499999' },
    ],
    evidence: { mint: 'https://sepolia.etherscan.io/tx/example', pool: 'https://app.uniswap.org/explore/pools/ethereum_sepolia/example' },
    mint: { finalized: true },
  };
  const transaction = `0x${'42'.repeat(32)}`;
  const demoPosition = {
    status: 'live', vault: '0.0.11721194', pair: 'mmrUSDC / mmrUSD',
    asOf: { block: '43961000' }, positions: [{ serial: '512', transaction, amounts: ['4.5', '4.25'], inRange: true }],
  };
  body.vaultState.assets = [
    { symbol: 'mmrUSDC', decimals: 6, balance: '0' },
    { symbol: 'mmrUSD', decimals: 6, balance: '3125000' },
  ];
  body.chain.fundedDesk = buildFundedDesk({ robinhood: position, saucerswap, ethereum, demoPosition });
  await mockVerified(page, body);
  const requests = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/')) requests.push({ method: request.method(), path });
  });
  await page.goto('/onboard');
  await expect(page.getByRole('heading', { name: 'Name your desk' })).toBeVisible();
  await page.getByLabel('Desk name').fill('Test desk');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'How much capital?' })).toBeVisible();
  await expect(page.getByRole('slider')).toHaveCount(1);
  await page.goto('/desk?view=funded');
  await expect(page.getByRole('tab', { name: 'Funded desk', selected: true })).toBeVisible();
  await expect(page.getByTestId('funded-desk')).toContainText('Robinhood Chain testnet');
  await expect(page.getByTestId('funded-desk')).toContainText('SaucerSwap');
  const sepolia = page.getByTestId('desk-venue-ethereum');
  await expect(sepolia).toContainText('Ethereum Sepolia');
  await expect(sepolia).toContainText('#235356');
  await expect(sepolia).toContainText('0.499999');
  await expect(sepolia.getByRole('link', { name: 'Sepolia mint' })).toHaveAttribute('href', ethereum.evidence.mint);
  const demoVault = page.getByTestId('desk-demo-vault');
  await expect(demoVault).toContainText('#512');
  await expect(demoVault).toContainText('4.25');
  await expect(demoVault.getByRole('link', { name: 'Vault mint receipt' })).toHaveAttribute('href', `https://hashscan.io/testnet/transaction/${transaction}`);
  await expect(page.getByTestId('funded-desk-value')).toHaveText('10.004487 USD stable');
  const card = id => page.locator(`[data-anchor="venue:${id}"]`);
  await expect(card('saucerswap')).toContainText('4.5 mmrUSDC');
  await expect(card('saucerswap')).toContainText('4.25 mmrUSD');
  await expect(card('robinhood')).toContainText('0.004489 USDG');
  await expect(card('uniswap')).toContainText('0.499999 WETH');
  await expect(card('vault')).toContainText('0 mmrUSDC');
  await expect(card('vault')).toContainText('3.125 mmrUSD');
  expect(requests.map(({ path }) => path)).not.toContain('/api/desk/market');
  expect(requests.every(({ method }) => method === 'GET')).toBe(true);
});

test('the template walkthrough connects a demo wallet and launches the configured simulation', async ({ page }) => {
  await mockVerified(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Scaffold HBAR template' }).click();
  await page.getByRole('link', { name: 'Try the wallet and setup walkthrough' }).click();
  const useWallet = page.getByRole('button', { name: 'Use provided wallet' });
  const accountUrl = 'https://testnet.mirrornode.hedera.com/api/v1/accounts/0.0.11720073';
  const tokenUrl = `${accountUrl}/tokens?token.id=0.0.429274`;
  let tokens = [];
  let mockDollars = [];
  await page.route(`${accountUrl}/tokens?token.id=0.0.11721058`, route => route.fulfill({ json: { tokens: mockDollars } }));
  await page.route(tokenUrl, route => route.fulfill({ json: { tokens } }));
  await page.route(accountUrl, route => route.fulfill({ json: { account: '0.0.1' } }));
  // The button can be visible before the page is interactive, so the click is repeated until it takes effect.
  await expect(async () => {
    await useWallet.click();
    await expect(page.getByRole('region', { name: 'Use the MakerMind demo wallet' }).getByRole('alert')).toContainText('Could not verify', { timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  await page.route(accountUrl, route => route.fulfill({ json: {
    account: '0.0.11720073', evm_address: '0x8eed9b6fbe43e34a683fb467ffbb7e6f82dbc4cb', deleted: false, balance: { balance: 150000000 },
  } }));
  await useWallet.click();
  const walletAlert = page.getByRole('region', { name: 'Use the MakerMind demo wallet' }).getByRole('alert');
  await expect(walletAlert).toContainText('no testnet USDC');
  tokens = [{ token_id: '0.0.11721057', decimals: 6, balance: 250000000 }];
  await useWallet.click();
  await expect(walletAlert).toContainText('Could not verify');
  mockDollars = [{ token_id: '0.0.11721058', decimals: 6, balance: 500000000 }];
  tokens = [{ token_id: '0.0.429274', decimals: 6, balance: 15699998 }];
  await useWallet.click();
  await expect(page.getByText('Demo wallet 0.0.11720073 · 1.5 testnet HBAR')).toBeVisible();
  await expect(page.locator('.figure')).toHaveText('500 testnet mmrUSD');
  await page.getByLabel('Funding token').selectOption({ label: 'USDC · 15.699998 available' });
  await expect(page.locator('.figure')).toHaveText('15.699998 testnet USDC');
  await page.getByRole('button', { name: '25%', exact: true }).click();
  await expect(page.locator('.figure')).toHaveText('3.924999 testnet USDC');
  const next = page.getByRole('button', { name: 'Continue', exact: true });
  await next.click();
  await page.getByRole('button', { name: /WETH \/ USDC/ }).click();
  await next.click();
  await page.getByRole('button', { name: /Robinhood Chain/ }).click();
  await next.click();
  await page.getByRole('button', { name: /Protect capital first/ }).click();
  await next.click();
  await page.getByRole('button', { name: 'Ask every time', exact: true }).click();
  await next.click();
  await expect(page.getByRole('heading', { name: /Your agents/ })).toBeVisible();
  await next.click();
  await expect(page.locator('dl.review').getByText('0.0.11720073', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Start simulation' }).click();
  await expect(page.getByRole('region', { name: 'Quiet market' })).toBeVisible();
  const setup = await page.evaluate(() => JSON.parse(localStorage.getItem('makermind.setup.v1')));
  expect(setup).toMatchObject({ demoWalletAccount: '0.0.11720073', fundingSnapshot: { tokenId: '0.0.429274', available: 15.699998, allocationPercent: 25 }, capital: 3.924999, asset: 'eth', goal: 'conservative', approval: { mode: 'manual' } });
  expect(setup.shares).not.toHaveProperty('robinhood');
});

test('the desk offers scenarios directly and old setup links open the scenario picker', async ({ page }) => {
  await mockVerified(page);
  await page.goto('/desk');
  await expect(page.getByRole('link', { name: 'Vault', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Setup', exact: true })).toHaveCount(0);
  await page.goto('/onboard?flow=simulation');
  await expect(page).toHaveURL(/\/desk\?view=scenarios$/);
  const picker = page.getByRole('button', { name: 'Market scenarios' });
  await picker.click();
  await expect(page.getByRole('menu')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('makermind.setup.v1'))).toBeNull();
});

test('the default and legacy links open the same verified desk with a numbered market chart', async ({ page }) => {
  await mockVerified(page);
  for (const url of ['/desk', '/desk?source=simulated']) {
    await page.goto(url);
    await expect(page.getByRole('group', { name: 'Desk source' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'Market price', selected: true })).toBeVisible();
    await expect(page.getByLabel('Price scale', { exact: true }).locator('text')).toHaveCount(5);
  }
  await page.getByRole('tab', { name: 'Uniswap position', exact: true }).click();
  await expect(page.getByTestId('funded-position')).toContainText('NFT #1103185');
  await page.getByLabel('Asset').selectOption('eth');
  await expect(page).toHaveURL(/asset=eth/);
  await expect(page.getByTestId('funded-position')).toContainText('USDG / TSLA');
  await expect(page.getByTestId('funded-position')).not.toContainText('WETH');
  for (let index = 0; index < 2; index++) {
    await page.getByRole('button', { name: 'USDC depeg' }).click();
    await expect(page).toHaveURL(/mode=depeg/);
    await expect(page.getByText('BACKTEST', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Live', exact: true }).click();
    await expect(page.getByText('VERIFIED', { exact: true }).first()).toBeVisible();
    await expect(page.getByTestId('funded-position')).toBeVisible();
  }
});

test('activity, exposure, shift and code tabs expose source, spend and receipts', async ({ page }) => {
  await mockVerified(page);
  await page.goto('/desk?mode=verified');
  await page.getByTestId('verified-tab-activity').click();
  await expect(page.getByTestId('verified-activity')).toContainText('Decision activity');
  await expect(page.getByTestId('verified-activity')).toContainText('0.0050 HBAR of 0.025 HBAR cap');
  await expect(page.getByTestId('verified-activity')).toContainText('decision-1');
  await expect(page.getByTestId('verified-activity')).toContainText('Events 5');
  // The mocked stream closes and reconnects. The client must not duplicate the
  // same stable event IDs or rewrite their original timestamps.
  await page.waitForTimeout(1500);
  await expect(page.getByTestId('verified-activity')).toContainText('Events 5');
  await expect(page.getByTestId('verified-activity').getByRole('link', { name: /Payment receipt/ })).toHaveAttribute('href', /hashscan/);
  await page.getByTestId('verified-tab-exposure').click();
  await expect(page.getByTestId('exposure-reserved')).toContainText('15');
  await expect(page.getByTestId('exposure-settled')).toContainText('30');
  await expect(page.getByTestId('exposure-released')).toContainText('5');
  await page.getByTestId('verified-tab-shift').click();
  await expect(page.getByTestId('shift-panel').getByRole('link', { name: /Combined HCS record/ })).toHaveAttribute('href', /messages\/12/);
  await expect(page.getByTestId('recenter-declined')).toContainText('COST_EXCEEDS_EXPECTED_GAIN');
  await page.getByTestId('verified-tab-code').click();
  await expect(page.getByTestId('scoring-hash')).toContainText('a'.repeat(64));
  await expect(page.getByTestId('scoring-panel')).toContainText('verify:scoring');
});

test('the decision tab follows one owner-scoped decision through risk, approval, submission and receipt', async ({ page }) => {
  const body = snapshot();
  await mockVerified(page, body);
  const decision = {
    id: `desk:${'d'.repeat(64)}`, owner: body.owner, vault: body.vault, network: 'hedera:testnet',
    asset: 'mmrUSDC/mmrUSD', action: 'reduction', status: 'pending-approval',
    terms: { serial: '530', liquidity: '1000000', amount0Min: '1', amount1Min: '1', nonce: '8',
      deadline: 1893456000 }, termsHash: 'a'.repeat(64),
    proposal: { summary: 'Reduce SaucerSwap position #530 by the exact approved liquidity.',
      source: 'verified-testnet-operator' },
    scores: { output: { expectedNet: -1.123379 } }, verdict: { status: 'APPROVE', reason: 'WITHIN_MANDATE' },
    quant: { sha256: 'b'.repeat(64), commit: 'c'.repeat(40) }, snapshotDigest: 'e'.repeat(64),
    candidate: { id: 'reduce-50bps' },
    coordination: { topic: '0.0.11720942' },
    risk: { status: 'APPROVE', reason: 'WITHIN_POLICY: matched the exact evidence',
      analyst: '0.0.11720934', risk: '0.0.11720937', reviewer: 'gemini-decision-1',
      proposalSequence: 14, verdictSequence: 15 },
    approval: { transactionId: '0.0.1@1.1' }, submission: { transactionId: '0.0.1@2.2' },
    receipt: null, expiresAt: '2030-01-01T00:00:00.000Z',
    createdAt: now, updatedAt: now,
  };
  await page.route('**/api/desk/decisions**', (route) => route.fulfill({ json: { status: 'ok', owner: body.owner, decisions: [decision] } }));
  await page.goto('/desk?mode=verified');
  await page.getByTestId('verified-tab-decision').click();
  await expect(page.getByTestId('decision-panel')).toContainText('Owner-authorized decision lifecycle');
  await expect(page.getByTestId('decision-pending-approval')).toContainText('reduce-50bps');
  await expect(page.getByTestId('decision-pending-approval')).toContainText('WITHIN_MANDATE');
  await expect(page.getByTestId('decision-risk')).toContainText('APPROVE');
  await expect(page.getByTestId('decision-risk')).toContainText('WITHIN_POLICY');
  await expect(page.getByTestId('decision-risk')).toContainText('gemini-decision-1');
  await expect(page.getByTestId('decision-risk').getByRole('link', { name: /HCS verdict/ }))
    .toHaveAttribute('href', /topics\/0\.0\.11720942\/messages\/15/);
  await expect(page.getByTestId('decision-pending-approval').getByRole('link', { name: /Owner approval/ }))
    .toHaveAttribute('href', /hashscan\.io\/testnet\/transaction\/0\.0\.1@1\.1/);
  await expect(page.getByTestId('decision-pending-approval')).toContainText('0.0.1@2.2');
  const review = page.getByRole('link', { name: 'Review exact terms' });
  await review.click();
  await expect(page.getByRole('dialog', { name: 'Review decision' })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/desk');
  expect(new URL(page.url()).searchParams.get('decision')).toBe(decision.id);
  await page.getByRole('button', { name: 'Back to desk' }).click();
  await expect(page.getByRole('dialog', { name: 'Review decision' })).toHaveCount(0);
  await expect(page.getByTestId('decision-panel')).toBeVisible();
});

test('an unavailable source and a stale snapshot are labelled, not turned into zero', async ({ page }) => {
  const unavailable = snapshot({ position: { ...position, status: 'unavailable', asOf: null, valuation: null, amounts: null,
    fees: { status: 'unavailable' }, error: 'RPC 503', source: 'rpc' },
  exposure: { status: 'unavailable', reason: 'ledger offline', source: 'owner-exposure-ledger' },
  shifts: { status: 'unavailable', reason: 'journal offline', source: 'venue-settlement-journal', shifts: [] } });
  await mockVerified(page, unavailable);
  await page.goto('/desk?mode=verified');
  await expect(page.getByTestId('position-unavailable')).toContainText('not a zero balance');
  await expect(page.getByTestId('funded-difference')).toHaveCount(0);
  await page.getByTestId('verified-tab-exposure').click();
  await expect(page.getByTestId('exposure-unavailable')).toContainText('ledger offline');
  await page.getByTestId('verified-tab-shift').click();
  await expect(page.getByTestId('shift-panel')).toContainText('journal offline');
});

test('a failed verified snapshot does not render a reading or a zero position', async ({ page }) => {
  await page.route('**/api/desk/verified**', (route) => route.fulfill({ status: 503, json: { error: 'verified snapshot offline' } }));
  await page.route('**/api/events?**', (route) => route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: '' }));
  await page.goto('/desk?mode=verified');
  await expect(page.getByTestId('funded-source-unavailable')).toContainText('verified snapshot offline');
  await expect(page.getByTestId('funded-source-unavailable')).toContainText('not a zero position');
  await expect(page.getByTestId('funded-block')).toHaveCount(0);
  await expect(page.locator('[data-anchor="venue:vault"]')).toContainText('Unavailable');
  await page.getByTestId('verified-tab-exposure').click();
  await expect(page.getByTestId('exposure-unavailable')).toContainText('verified snapshot offline');
});

test('pausing playback does not revoke the vault and a stale block keeps its timestamp', async ({ page }) => {
  const cached = snapshot({ position: { ...position, status: 'cached', stale: true, source: 'cache', readAt: now, error: 'RPC 503' } });
  await mockVerified(page, cached);
  await page.goto('/desk?mode=verified');
  await expect(page.getByTestId('position-cache')).toContainText('originally read');
  await page.getByTestId('playback-toggle').click();
  await expect(page.getByTestId('playback-toggle')).toHaveText('Resume playback');
  await expect(page.getByRole('link', { name: /Vault controls/ })).toHaveCount(0);
  await expect(page.getByTestId('funded-position')).toContainText('NFT #1103185');
});

test('verified mode exposes the SaucerSwap position and the funded desk total', async ({ page }) => {
  const current = snapshot();
  await mockVerified(page, { ...current, chain: { ...current.chain, saucerswapPosition: saucerswap,
    fundedDesk: buildFundedDesk({ robinhood: position, saucerswap }) } });
  await page.goto('/desk?mode=verified');
  await page.getByRole('tab', { name: 'SaucerSwap', exact: true }).click();
  await expect(page.getByTestId('saucerswap-position')).toContainText('serial 493');
  await page.getByRole('tab', { name: 'Funded desk', exact: true }).click();
  await expect(page.getByTestId('funded-desk-value')).toContainText('10.004487 USD stable');
  await expect(page.getByText('VERIFIED', { exact: true }).first()).toBeVisible();
});

async function chooseScenario(page, name) {
  await page.getByRole('button', { name: 'Market scenarios' }).click();
  await page.getByRole(name === 'Return to desk' ? 'menuitem' : 'menuitemradio', { name, exact: true }).click();
}

test('buy pressure quotes the pool and updates its chart only from a confirmed testnet receipt', async ({ page }) => {
  await mockVerified(page);
  const base = { block: '43980000', before: '0.98', position: '530', inventoryBefore: { base: '5', quote: '5', inRange: true }, tradingEnabled: true };
  const quote = { ...base, bps: 300, target: '1.0094', reached: true, quotedInput: '12.78', output: '12.83',
    inventoryAfter: { base: '0', quote: '10', inRange: false } };
  let posts = 0;
  let settled = false;
  const txId = '0.0.11721056@1.000000000';
  await page.route('**/api/desk/pressure?bps=0', route => route.fulfill({ json: base }));
  await page.route('**/api/desk/pressure?bps=300&block=43980000', route => route.fulfill({ json: quote }));
  await page.route('**/api/desk/pressure/trade', route => {
    posts++;
    expect(route.request().postDataJSON()).toEqual({ block: base.block, bps: 300 });
    return route.fulfill({ json: { status: 'pending', txId } });
  });
  const evaluationId = '30498991-7492-417c-b9ba-fba2f6d58a12';
  await page.route('**/api/desk/evaluations?request=' + evaluationId, route => route.fulfill({ json: {
    online: true, evaluation: { requestId: evaluationId, triggerReceipt: txId, phase: 'complete', outcome: 'HOLD',
      reason: 'Mapped benchmark is read-only.', modelUsage: 'skipped-policy' },
  } }));
  await page.route('**/api/desk/pressure/trade?block=*', route => route.fulfill({ json: settled ? {
    evaluationRequestId: evaluationId,
    status: 'confirmed', url: 'https://hashscan.io/testnet/transaction/example', txId, block: '43980010', before: '0.98',
    beforeBlock: base.block, target: quote.target, executionPrice: '1.0082', price: '1.0081', inventory: { base: '0.1', quote: '9.8' },
  } : { status: 'pending', txId } }));
  await page.goto('/desk?view=scenarios');
  await expect(page.getByRole('button', { name: '+3%', exact: true })).toHaveCount(0);
  await chooseScenario(page, 'Buy pressure');
  await page.getByRole('button', { name: '+3%', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Hedera buy pressure' });
  const submit = panel.getByRole('button', { name: 'Run scenario on Hedera testnet' });
  await expect(page.getByText('Requested target 1.0094')).toBeVisible();
  await expect(page.getByLabel('Pool price scale').locator('text')).toHaveCount(5);
  await expect(page.getByText(/Observed pool price/)).toContainText('0.98');
  expect(posts).toBe(0);
  await submit.click();
  await expect(submit).toBeDisabled();
  await expect(page.getByText(/Checking Hedera confirmation/)).toContainText(txId);
  await page.reload();
  await expect(page.getByText(/Checking Hedera confirmation/)).toContainText(txId);
  settled = true;
  await expect(page.getByText(/Observed pool price/)).toContainText('1.0081');
  await expect(page.getByRole('link', { name: /Testnet receipt/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Last confirmed scenario' })).toContainText('+2.87%');
  const review = panel.getByRole('region', { name: 'Funded Hedera evaluation' });
  await expect(review).toContainText('Mapped benchmark is read-only.');
  await expect(review.getByRole('link', { name: /Triggering trader swap/ })).toHaveAttribute('href', 'https://hashscan.io/testnet/transaction/' + txId);
  await page.reload();
  await expect(review).toContainText('Mapped benchmark is read-only.');
  expect(posts).toBe(1);
});

test('buy pressure keeps the observed price if a quote fails or funded trading is disabled', async ({ page }) => {
  await mockVerified(page);
  const base = { block: '43980000', before: '1.00', position: '530', inventoryBefore: { base: '5', quote: '5' }, tradingEnabled: false };
  let unavailable = true;
  await page.route('**/api/desk/pressure?bps=0', route => route.fulfill({ json: base }));
  await page.route('**/api/desk/pressure?bps=500&block=*', route => route.fulfill(unavailable ?
    { status: 503, json: { error: 'Quote unavailable' } } : { json: { ...base, bps: 500, target: '1.05', reached: true, output: '1', quotedInput: '1', inventoryAfter: base.inventoryBefore } }));
  await page.goto('/desk?view=pressure');
  await page.getByRole('button', { name: '+5%' }).click();
  await expect(page.getByRole('region', { name: 'Hedera buy pressure' }).getByRole('alert')).toHaveText('Quote unavailable');
  unavailable = false;
  await page.getByRole('button', { name: '+5%' }).click();
  await expect(page.getByRole('button', { name: 'Run scenario on Hedera testnet' })).toBeDisabled();
  await expect(page.getByText(/Observed pool price/)).toContainText('1.00');
});

test('market scenarios use the desk engine, preserve the opening price and open historical replays', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockVerified(page);
  const tradeRequests = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/desk/pressure/trade' && request.method() === 'POST') tradeRequests.push(request.url());
  });
  await page.goto('/desk?view=scenarios');
  const trigger = page.getByRole('button', { name: 'Market scenarios' });
  const volatility = page.locator('footer .dial').filter({ hasText: 'Hourly volatility' });
  const menu = page.getByRole('menu', { name: 'Market scenarios' });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await trigger.press('ArrowUp');
    await expect(menu.getByRole('menuitemradio')).toHaveCount(6);
    await expect(menu).toBeInViewport({ ratio: 1 });
    const box = await trigger.boundingBox(), list = await menu.boundingBox(), dial = await volatility.boundingBox();
    expect(list.y + list.height).toBeLessThanOrEqual(box.y);
    expect(box.x + box.width).toBeLessThanOrEqual(dial.x);
    expect(Math.abs((box.y + box.height / 2) - (dial.y + dial.height / 2))).toBeLessThan(2);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
  }
  await chooseScenario(page, 'Quiet market');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Mode' })).toBeVisible();
  await expect(page.getByText('No action submitted.', { exact: false })).toBeVisible();
  await expect(page.locator('.verified-mode')).toBeVisible();
  await expect(page.getByTestId('funded-desk-summary')).toBeVisible();
  await chooseScenario(page, 'Price whipsaw');
  const workspace = page.getByRole('region', { name: 'Price whipsaw', exact: true });
  expect(await workspace.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const path = page.getByLabel('Simulated price level').locator('polyline');
  await expect(page.getByText('Scenario 196.22', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Next step' }).click();
  await expect(page.getByText('Scenario 184.78', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Next step' }).click();
  await expect(page.getByText('Scenario 190.50', { exact: true })).toBeVisible();
  expect((await path.getAttribute('points')).split(' ')).toHaveLength(4);
  await page.getByRole('button', { name: 'Reset to opening price' }).click();
  await expect(page.getByText('Step 0 of 3')).toBeVisible();
  expect((await path.getAttribute('points')).split(' ')).toHaveLength(1);
  await chooseScenario(page, 'Liquidity shifts between venues');
  await page.getByLabel('Destination quote').selectOption('divergent');
  await expect(page.getByText('Risk Officer · VETO')).toBeVisible();
  for (const replay of ['depeg', 'hims']) {
    await chooseScenario(page, replay === 'depeg' ? 'Stablecoin depeg and recovery' : 'Weekend stock squeeze');
    await expect(page).toHaveURL(new RegExp('mode=' + replay));
    await expect(page.getByRole('img', { name: replay === 'depeg' ? /USDC price/ : /HIMS stock-token price/ })).toBeVisible();
  }
  expect(tradeRequests).toEqual([]);
});

test('each desk agent opens its own updating worker journal', async ({ page }) => {
  const archived = snapshot();
  archived.vault = archived.vaultState.vault = '0.0.11721019';
  await mockVerified(page, archived);
  let completed = false;
  await page.route('**/api/desk/workers?actor=*', route => {
    const actor = new URL(route.request().url()).searchParams.get('actor');
    if (actor === 'Risk Officer') return route.fulfill({ status: 503, json: {} });
    const jobs = actor === 'Analyst' ? [{ id: 'one', task: 'Reviewing the quoted price', decision: 'desk:one',
      source: 'hedera-testnet', summary: completed ? '3 valid votes · HOLD' : null, started: now, ended: completed ? now : null, outcome: completed ? 'COMPLETED' : null }] : [];
    return route.fulfill({ json: { actor, jobs } });
  });
  await page.goto('/desk?mode=verified');
  const dialog = page.getByRole('dialog');
  for (const actor of ['Analyst', 'Risk Officer', 'Quant engine', 'Executor']) {
    await page.getByRole('button', { name: actor + ' worker log', exact: true }).click();
    await expect(dialog).toHaveAccessibleName(actor + ' · worker log');
    const identity = { Analyst: ['0.0.11720934', '0.0.11758207'], 'Risk Officer': ['0.0.11720937', '0.0.11758210'], Executor: ['0.0.11719995', '0.0.11720880'] }[actor];
    if (identity) {
      await expect(dialog.getByRole('link', { name: identity[0] })).toHaveAttribute('href', 'https://hashscan.io/testnet/account/' + identity[0]);
      await expect(dialog.getByRole('link', { name: 'HCS-11 profile' })).toHaveAttribute('href', 'https://hashscan.io/testnet/topic/' + identity[1]);
    } else {
      await expect(dialog.getByRole('navigation')).toHaveCount(0);
    }
    if (actor === 'Analyst') {
      await expect(dialog).toContainText('Started');
      completed = true;
      await expect(dialog).toContainText('Completed');
      await expect(dialog.locator('li')).toHaveCount(2);
      await expect(dialog).toContainText('3 valid votes · HOLD');
    } else if (actor === 'Risk Officer') {
      await expect(dialog).toContainText('unavailable');
    } else {
      await expect(dialog).toContainText('No jobs recorded');
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel('Open worker log').selectOption('Analyst');
  await expect(dialog).toBeInViewport();
  await dialog.getByRole('button', { name: 'Close worker log' }).click();
});
test('mobile chart labels stay readable above the balances and scenario controls', async ({ page }) => {
  await mockVerified(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/desk');
  const ticks = page.getByLabel('Price scale', { exact: true }).locator('text');
  await expect(ticks).toHaveCount(5);
  for (const tick of await ticks.all()) {
    await expect(tick).toBeInViewport({ ratio: 1 });
    expect(await tick.evaluate(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return document.elementFromPoint(x + width / 2, y + height / 2)?.closest('svg') === el.ownerSVGElement;
    })).toBe(true);
  }
});

test('each scenario reviews the displayed step and discards a superseded AI verdict', async ({ page }) => {
  await mockVerified(page);
  await page.route('**/api/desk/pressure?bps=0', route => route.fulfill({ json: {
    block: '43980000', before: '0.98', inventoryBefore: { base: '5', quote: '5' } } }));
  const reviewed = [];
  await page.route('**/api/desk/scenario-review?*', route => {
    const input = JSON.parse(new URL(route.request().url()).searchParams.get('step'));
    reviewed.push(input);
    return route.fulfill({ json: { recommendation: 'HOLD', votes: [{ label: 'Test voter', choice: 'HOLD', confidence: 0.9 }],
      reason: 'Fixture review', unavailable: [], risk: { available: true, model: 'Test reviewer', status: 'APPROVE', checks: [] } } });
  });
  const review = page.getByRole('region', { name: 'AI review of this step' });
  for (const [id, path] of Object.entries({ quiet: 'scenario=quiet', whipsaw: 'scenario=whipsaw', flow: 'scenario=flow',
    depeg: 'mode=depeg', hims: 'mode=hims', buy: 'view=pressure' })) {
    await page.goto('/desk?' + path);
    if (id === 'depeg' || id === 'hims') await page.getByRole('button', { name: 'Next agent decision' }).click();
    await review.getByRole('button', { name: 'Ask AI about this step' }).click();
    await expect(review).toContainText('AI Risk Officer · APPROVE');
    await expect(review).toContainText('on the Analyst’s HOLD recommendation');
    expect(reviewed.at(-1).scenario).toBe(id);
    expect(reviewed.at(-1).price).toBeGreaterThan(0);
    if (id === 'whipsaw') {
      await page.getByRole('button', { name: 'Next step' }).click();
      await expect(review).not.toContainText('Test reviewer');
    }
  }
});

test('registered agents follow the selected desk and an unknown vault stays pending', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('makermind.setup.v1', JSON.stringify({
    name: 'Other wallet', wallet: { position: { serial: '999' } },
  })));
  await page.goto('/onboard?owner=0.0.100&vault=0.0.101');
  const selector = page.getByRole('combobox', { name: 'Registered desk', exact: true });
  await expect(selector).toHaveValue('0.0.100/0.0.101');
  await expect(page.getByRole('link', { name: '0.0.102 ↗' })).toBeVisible();
  await selector.selectOption('0.0.200/0.0.201');
  await expect(page.getByRole('link', { name: '0.0.102 ↗' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: '0.0.203 ↗' })).toBeVisible();
  await page.getByRole('link', { name: 'Open registered desk (read-only)' }).click();
  const team = page.getByLabel('Desk agent registration');
  await team.getByText('Registered agents · read-only').click();
  await expect(team.getByRole('link', { name: /Analyst 0.0.202/ })).toHaveAttribute('href', 'https://hashscan.io/testnet/account/0.0.202');
  await expect(team.getByRole('link', { name: /HCS topic 0.0.204/ })).toBeVisible();
  await expect(page.getByLabel('Your liquidity positions')).toHaveCount(0);
  await page.reload();
  await team.getByText('Registered agents · read-only').click();
  await expect(team.getByText(/Vault 0.0.201/)).toBeVisible();
  await page.goto('/desk/live?owner=0.0.100&vault=0.0.101');
  await team.getByText('Registered agents · read-only').click();
  await expect(team.getByRole('link', { name: /Risk Officer 0.0.103/ })).toBeVisible();
  await page.goto('/desk/live?owner=0.0.100&vault=0.0.201');
  await expect(team).toHaveText('Agent setup pending');
  await expect(team.getByRole('link')).toHaveCount(0);
});
