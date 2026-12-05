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
  await page.route('**/api/desk/market**', (route) => route.fulfill({ json: { asset: 'nvda', live: true, price: 190.5,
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
    status: 'live',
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
  body.chain.fundedDesk = buildFundedDesk({ robinhood: position, saucerswap, ethereum, demoPosition });
  await mockVerified(page, body);
  const requests = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/')) requests.push({ method: request.method(), path });
  });
  await page.goto('/onboard');
  await expect(page.getByRole('heading', { name: 'Funded testnet desk' })).toBeVisible();
  await expect(page.getByRole('slider')).toHaveCount(0);
  await page.getByRole('link', { name: 'View funded positions' }).click();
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
  expect(requests.map(({ path }) => path)).not.toContain('/api/desk/market');
  expect(requests.every(({ method }) => method === 'GET')).toBe(true);
});

test('simulation customization and quick reset only save virtual capital', async ({ page }) => {
  await mockVerified(page);
  const readSetup = () => page.evaluate(() => JSON.parse(localStorage.getItem('makermind.setup.v1')));
  await page.goto('/onboard');
  await page.getByRole('button', { name: 'Customize setup' }).click();
  await page.getByRole('button', { name: '50,000', exact: true }).click();
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByText('50,000 mUSD', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Start simulation' }).click();
  await expect(page.getByTestId('source-simulated')).toHaveClass(/on/);
  expect(await readSetup()).toMatchObject({ source: 'simulation', capital: 50_000 });

  await page.getByRole('link', { name: 'Setup', exact: true }).click();
  await page.getByRole('button', { name: 'Start simulation' }).click();
  await expect(page.getByTestId('source-simulated')).toHaveClass(/on/);
  const reset = await readSetup();
  expect(reset).toMatchObject({ source: 'simulation', capital: 1_000, goal: 'balanced', rules: [] });
  expect(reset).not.toHaveProperty('vault');
});

test('verified mode is a separate source and never relabels the funded position', async ({ page }) => {
  await mockVerified(page);
  await page.goto('/desk?mode=verified');
  await expect(page).toHaveURL(/mode=live&source=verified/);
  await expect(page.getByTestId('source-verified')).toHaveClass(/on/);
  await expect(page.getByTestId('funded-position')).toContainText('USDG / TSLA');
  await expect(page.getByTestId('funded-position')).toContainText('NFT #1103185');
  await expect(page.getByTestId('funded-position')).not.toContainText('WETH');
  await page.getByLabel('Asset').selectOption('eth');
  await expect(page).toHaveURL(/asset=eth/);
  await expect(page.getByTestId('funded-position')).toContainText('USDG / TSLA');
  await expect(page.getByTestId('funded-position')).not.toContainText('WETH');
  // Switch to simulation and back twice; the verified position remains distinct.
  for (let index = 0; index < 2; index++) {
    await page.getByTestId('source-simulated').click();
    await expect(page.getByTestId('source-simulated')).toHaveClass(/on/);
    await page.getByTestId('source-verified').click();
    await expect(page.getByTestId('source-verified')).toHaveClass(/on/);
    await expect(page.getByTestId('funded-position')).toBeVisible();
  }
  for (let index = 0; index < 2; index++) {
    await page.getByRole('button', { name: 'USDC depeg' }).click();
    await expect(page).toHaveURL(/mode=depeg/);
    await expect(page.getByText('BACKTEST', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Live', exact: true }).click();
    await expect(page.getByTestId('source-verified')).toHaveClass(/on/);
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
  await expect(page.getByRole('link', { name: /Vault controls/ })).toHaveAttribute('href', '/vault');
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
  await expect(page.getByTestId('source-verified')).toHaveClass(/on/);
});
