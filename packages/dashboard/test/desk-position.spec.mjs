import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { buildFundedDesk } from '../../decision/funded-desk.mjs';

const position = JSON.parse(readFileSync(new URL('./fixtures/robinhood-position.json', import.meta.url), 'utf8'));
const saucerswap = JSON.parse(readFileSync(new URL('./fixtures/saucerswap-position.json', import.meta.url), 'utf8'));
const now = Date.now();
const market = (asset = 'nvda') => ({
  asset, live: true, price: asset === 'eth' ? 3300 : 190.5, at: now - 60_000, hourlyVol: 0.012,
  closes: Array.from({ length: 80 }, (_, index) => [now - (80 - index) * 60_000, (asset === 'eth' ? 3300 : 190.5) + Math.sin(index / 7) * 2]),
});
const chain = (robinhoodPosition = position, saucerswapPosition = saucerswap, fundedDesk = buildFundedDesk({ robinhood: robinhoodPosition, saucerswap: saucerswapPosition })) => ({
  at: now, pool: { name: 'NVDA / USDG', volume1h: 120000, volume24h: 2400000, liquidity: 9000000, trades1h: 142 },
  messages: { topic: '0.0.11720942', count: 12, lastAt: now }, decisions: { topic: '0.0.11720113', count: 11, lastAt: now },
  position: { id: '1102981', liquidity: '978432938475734', open: true }, robinhoodPosition, saucerswapPosition, fundedDesk, quotes: {}, venues: {},
});

async function mockDesk(page, robinhoodPosition, saucerswapPosition = saucerswap, fundedDesk = null) {
  await page.route('**/api/desk/market**', async (route) => {
    const asset = new URL(route.request().url()).searchParams.get('asset') ?? 'nvda';
    await route.fulfill({ json: market(asset) });
  });
  await page.route('**/api/desk/verified**', (route) => route.fulfill({ json: { position: robinhoodPosition, chain: chain(robinhoodPosition, saucerswapPosition,
    fundedDesk ?? buildFundedDesk({ robinhood: robinhoodPosition, saucerswap: saucerswapPosition })) } }));
}

const openReport = async (page) => {
  await expect(page.getByTestId('verified-tab-position')).toBeVisible();
  await page.getByTestId('verified-tab-position').click();
  await expect(page.getByTestId('funded-position')).toBeVisible();
};
const openSaucerswap = async (page) => {
  await expect(page.getByTestId('verified-tab-saucerswap')).toBeVisible();
  await page.getByTestId('verified-tab-saucerswap').click();
  await expect(page.getByTestId('saucerswap-position')).toBeVisible();
};
const openDesk = async (page) => {
  await expect(page.getByTestId('verified-tab-desk')).toBeVisible();
  await page.getByTestId('verified-tab-desk').click();
  await expect(page.getByTestId('funded-desk')).toBeVisible();
};

test('the funded USDG/TSLA position stays separate from both selector assets', async ({ page }) => {
  await mockDesk(page, position);
  await page.goto('/desk?asset=nvda');
  await openReport(page);

  const report = page.getByTestId('funded-position');
  await expect(report).toContainText('Robinhood Chain testnet');
  await expect(report).toContainText('NFT #1103185');
  await expect(page.getByTestId('funded-status')).toHaveText('LIVE');
  await expect(page.getByTestId('funded-block')).toHaveText(position.asOf.block);
  await expect(page.getByTestId('funded-fees')).toHaveText('No fees to collect');
  await report.getByText('Performance and pool details').click();
  await expect(page.getByTestId('funded-amount-usdg')).toContainText('2339 raw');
  await expect(page.getByTestId('funded-amount-tsla')).toContainText('15999999998131 raw');
  await expect(page.getByTestId('funded-hold-basis')).toContainText('0.002339 USDG');
  await expect(page.getByTestId('funded-hold-basis')).toContainText('0.000015999999998131 TSLA');
  await expect(page.getByTestId('funded-difference')).toContainText('0.000000 USDG');
  await expect(report).not.toContainText('NVDA');
  await expect(report).not.toContainText('WETH');
  await expect(report.locator('a', { hasText: 'Mint receipt' })).toHaveAttribute('href', /0x11f1abd0/);
  await expect(report.locator('a', { hasText: 'Hedera audit message' })).toHaveAttribute('href', /0\.0\.11720113\/messages\/11/);

  await page.getByLabel('Asset').selectOption('eth');
  await expect(page).toHaveURL(/asset=eth/);
  await openReport(page);
  await expect(page.getByTestId('funded-position')).toContainText('NFT #1103185');
  await expect(page.getByTestId('funded-position')).toContainText('Robinhood Chain testnet');
  await expect(page.getByTestId('funded-position')).not.toContainText('WETH');
});

test('the funded desk opens the Uniswap fee preview with separate snapshot and preview blocks', async ({ page }) => {
  await mockDesk(page, position);
  await page.route('**/api/desk/demo/uniswap', route => route.fulfill({ json: {
    tokenId: position.tokenId, block: '161056962', at: '2026-12-04T21:36:38Z', fees: { usdg: '0.000007', tsla: '0' },
  } }));
  await page.goto('/desk?view=funded');
  await page.getByRole('button', { name: 'View Uniswap position and fees' }).click();
  await expect(page).toHaveURL(/view=position/);
  await expect(page.getByRole('tab', { name: 'Uniswap position' })).toHaveAttribute('aria-selected', 'true');
  const report = page.getByTestId('funded-position');
  await expect(report.getByText('2339 raw')).toBeHidden();
  await report.getByRole('button', { name: 'Check collectible fees' }).click();
  await expect(report.getByRole('status')).toContainText('0.000007 USDG and 0 TSLA collectible');
  await expect(report.getByRole('link', { name: 'Block 161056962' })).toHaveAttribute('href', /block\/161056962$/);
  await expect(page.getByTestId('funded-block')).toHaveText(position.asOf.block);
  await page.route('**/api/desk/demo/uniswap?action=increase', route => route.fulfill({ json: {
    action: 'increase', simulated: false, limits: { usdg: '0.00024', tsla: '0.0000016' }, blockers: ['PERMIT2_APPROVALS_PENDING'],
    block: '161056963', at: '2026-12-04T21:36:40Z',
  } }));
  await report.getByText('Preview adding or removing liquidity').click();
  await report.getByLabel('Change to preview').selectOption('increase');
  await report.getByRole('button', { name: 'Check liquidity change' }).click();
  await expect(report.getByText(/Maximum deposit/)).toContainText('0.00024 USDG');
  await expect(report.getByText('The owner needs to approve token spending for this deposit.')).toBeVisible();
});

test('an unavailable position read is not rendered as zero P&L or a fresh block', async ({ page }) => {
  const unavailable = {
    schemaVersion: 1, status: 'unavailable', stale: false, source: 'rpc', readAt: null, servedAt: new Date(now).toISOString(),
    error: 'connect ECONNREFUSED 127.0.0.1:8545', asOf: null,
    network: { name: 'Robinhood Chain testnet', chainId: '46630' }, venue: 'Uniswap v4',
    pair: { label: 'USDG / TSLA' }, manager: position.manager, poolId: position.poolId, tokenId: '1103185',
    owner: { expected: position.owner.expected, observed: null, matches: null },
    amounts: null, fees: { status: 'unavailable', usdg: null, tsla: null }, valuation: null, costs: null,
    custody: { managedIdle: { status: 'not-established', note: 'Not counted.' } }, evidence: position.evidence,
  };
  await mockDesk(page, unavailable);
  await page.goto('/desk?asset=nvda');
  await openReport(page);
  await expect(page.getByTestId('position-unavailable')).toContainText('not a zero balance');
  await expect(page.getByTestId('position-unavailable')).toContainText('ECONNREFUSED');
  await expect(page.getByTestId('funded-difference')).toHaveCount(0);
  await expect(page.getByTestId('funded-block')).toHaveCount(0);
});

test('a stale cached snapshot keeps its original block and timestamp', async ({ page }) => {
  const cached = { ...position, status: 'cached', stale: true, source: 'cache', servedFromCache: true,
    error: 'Robinhood testnet RPC returned HTTP 503', servedAt: new Date(now).toISOString() };
  await mockDesk(page, cached);
  await page.goto('/desk?asset=nvda');
  await openReport(page);
  await expect(page.getByTestId('funded-status')).toHaveText('CACHED');
  await expect(page.getByTestId('position-cache')).toContainText('originally read');
  await expect(page.getByTestId('position-cache')).toContainText('HTTP 503');
  await expect(page.getByTestId('funded-block')).toHaveText(position.asOf.block);
  await expect(page.getByTestId('funded-difference')).toContainText('0.000000 USDG');
});

test('the funded SaucerSwap position counts the reduction proceeds once and keeps its Hedera identity', async ({ page }) => {
  await mockDesk(page, position, saucerswap);
  await page.goto('/desk?asset=nvda');
  await expect(page.getByTestId('funded-desk-summary')).toContainText('Funded desk');
  await openSaucerswap(page);

  const report = page.getByTestId('saucerswap-position');
  await expect(report).toContainText('SaucerSwap V2');
  await expect(report).toContainText('Hedera testnet');
  await expect(report).toContainText('serial 493');
  await expect(report).toContainText('0.0.11721019');
  await expect(page.getByTestId('saucerswap-status')).toHaveText('LIVE');
  await expect(page.getByTestId('saucerswap-block')).toHaveText(saucerswap.asOf.block);
  await expect(page.getByTestId('saucerswap-amount-usdc')).toContainText('2000000 raw');
  await expect(page.getByTestId('saucerswap-amount-tstock')).toContainText('2000000 raw');
  await expect(page.getByTestId('saucerswap-fees')).toContainText('0.000000 USDC');
  await expect(page.getByTestId('saucerswap-principal')).toContainText('4.000000 USDC');
  await expect(page.getByTestId('saucerswap-collected')).toContainText('5.999998 USDC');
  await expect(page.getByTestId('saucerswap-total')).toContainText('9.999998 USDC');
  await expect(page.getByTestId('saucerswap-hold')).toContainText('10.000000 USDC');
  await expect(page.getByTestId('saucerswap-difference')).toContainText('-0.000002 USDC');
  await expect(page.getByTestId('saucerswap-costs')).toContainText('1.59033672 HBAR');
  await expect(report).not.toContainText('NVDA');
  await expect(report).not.toContainText('USDG');
  await expect(report.locator('a', { hasText: 'Reduction' })).toHaveAttribute('href', /0xe0ffd9ca/);
  await expect(report.locator('a', { hasText: 'Hedera audit message' })).toHaveAttribute('href', /0\.0\.11720113\/messages\/10/);
});

test('the funded desk total keeps live testnet values and excludes simulated balances', async ({ page }) => {
  await mockDesk(page, position, saucerswap);
  await page.goto('/desk?asset=nvda');
  await openDesk(page);

  const desk = page.getByTestId('funded-desk');
  await expect(desk).toContainText('Funded desk · live testnet only');
  await expect(desk).toContainText('Simulated balances excluded');
  await expect(page.getByTestId('funded-desk-status')).toHaveText('live');
  await expect(page.getByTestId('funded-desk-value')).toContainText('10.004487 USD stable');
  await expect(page.getByTestId('funded-desk-hold')).toContainText('10.004489 USD stable');
  await expect(page.getByTestId('funded-desk-difference')).toContainText('-0.000002 USD stable');
  await expect(page.getByTestId('funded-desk-fees')).toContainText('0.000000 USD stable');
  await expect(page.getByTestId('desk-venue-robinhood')).toContainText('USDG');
  await expect(page.getByTestId('desk-venue-saucerswap')).toContainText('USDC');
  await expect(page.getByTestId('desk-venue-saucerswap')).toContainText('5.999998');
  await expect(page.getByTestId('desk-venue-ethereum')).toContainText('No funded MakerMind position');
  await expect(page.getByTestId('funded-desk-costs')).toContainText('ETH');
  await expect(page.getByTestId('funded-desk-costs')).toContainText('HBAR');
  await expect(page.getByTestId('funded-desk-costs')).toContainText('time-aligned conversion');
  await expect(page.getByTestId('funded-desk-after-costs')).toHaveCount(0);
});

test('the verified desk shows the reconciled net and labels the separate Sepolia quote', async ({ page }) => {
  const ethereum = { status: 'live', source: 'rpc', asOf: { block: '12281513' }, network: { chainId: '11155111' }, position: { tokenId: '235356', feeTier: '0.05%', inRange: true },
    valuation: { quote: 'Pool test USDC', status: 'reconciled', valueRaw: '200002', lifetimeFeesRaw: '0', afterPositionGasRaw: '-7388' } };
  const desk = buildFundedDesk({ robinhood: position, saucerswap, ethereum });
  desk.total.net = { afterGasRaw: '-96592', afterTrackedCostsRaw: '-96594', scope: 'Tracked position receipts and signal payments.' };
  await mockDesk(page, position, saucerswap, desk);
  await page.goto('/desk?asset=nvda');
  await openDesk(page);
  await expect(page.getByTestId('funded-desk-after-costs')).toContainText('-0.096594 USD stable');
  const venue = page.getByTestId('desk-venue-ethereum');
  await expect(venue).toContainText('In range');
  await expect(venue).toContainText('0.200002 Pool test USDC');
  await expect(venue).toContainText('Lifetime fees 0.000000 Pool test USDC');
});

test('confirmed empty venues offer a labelled replay and an RPC failure does not', async ({ page }) => {
  const r = { ...position, status: 'empty' }, s = { ...saucerswap, status: 'empty' };
  await mockDesk(page, r, s);
  await page.goto('/desk?asset=nvda');
  await openDesk(page);
  const link = page.getByRole('link', { name: 'Explore the simulated depeg replay' });
  await expect(link).toHaveAttribute('href', '/desk?mode=depeg');
  await mockDesk(page, r, { ...s, status: 'unavailable' });
  await page.reload();
  await openDesk(page);
  await expect(page.getByTestId('funded-desk-status')).toHaveText('partial');
  await expect(link).toHaveCount(0);
});

test('an unavailable SaucerSwap read is not rendered as a fresh zero', async ({ page }) => {
  const unavailable = { ...saucerswap, status: 'unavailable', stale: false, source: 'rpc', readAt: null,
    asOf: null, error: 'Hedera RPC returned HTTP 503', amounts: null, fees: { status: 'unavailable' }, valuation: null, costs: null };
  await mockDesk(page, position, unavailable);
  await page.goto('/desk?asset=nvda');
  await openSaucerswap(page);
  await expect(page.getByTestId('saucerswap-unavailable')).toContainText('not a zero balance');
  await expect(page.getByTestId('saucerswap-unavailable')).toContainText('HTTP 503');
  await expect(page.getByTestId('saucerswap-difference')).toHaveCount(0);
  await expect(page.getByTestId('saucerswap-block')).toHaveCount(0);
});
