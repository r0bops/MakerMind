import { expect, test } from '@playwright/test';

test('an LP can compare a strategy, holding, and a reduction under their own limit', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/shadow-report');
  await expect(page.getByRole('heading', { name: 'Shadow report' })).toBeVisible();
  const makerMind = page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: /MakerMind/ }) });
  const lp = page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: /Your strategy/ }) });
  await expect(makerMind).toContainText('Reduce liquidity by 60%');
  await expect(makerMind).toContainText('10.8089');
  await page.getByLabel('Maximum liquidity reduction (%)').fill('30.50');
  await page.getByLabel('Your strategy in this scenario').selectOption('reduce-60');
  await expect(lp).toContainText('Over your limit');
  await expect(makerMind).toContainText('Reduce liquidity by 30%');
  await expect(makerMind).toContainText('10.4871');
  await page.getByRole('button', { name: 'Copy summary' }).click();
  await expect(page.getByRole('region', { name: 'Modeled ending values' }).getByRole('status')).toHaveText('Copied report summary.');
  const summary = await page.evaluate(() => navigator.clipboard.readText());
  expect(summary).toContain('Maximum liquidity reduction 30.5%.');
  expect(summary).toContain('MakerMind · Reduce liquidity by 30%');
  await page.getByLabel('Market scenario').selectOption('quiet-market');
  await expect(makerMind).toContainText('Keep position');
  await page.getByLabel('Maximum liquidity reduction (%)').fill('101');
  await expect(page.getByRole('region', { name: 'Your constraints' }).getByRole('alert')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy summary' })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
