import { expect, test } from '@playwright/test';

test('a funded evaluation keeps the same decision through owner review and receipt', async ({ page }) => {
  const requestId = '9d12f925-0b62-4939-b02d-063c056fa028';
  const decisionId = 'desk:' + 'a'.repeat(64);
  const transactionId = '0.0.123@1796500000.000000001';
  const evaluation = { requestId, decisionId, phase: 'tracking', outcome: 'REDUCE_25', serial: '530',
    decision: { id: decisionId, owner: '0.0.11720073', vault: '0.0.11721194', status: 'pending-approval' } };
  await page.route('**/api/desk/evaluations*', route => {
    if (route.request().method() === 'POST') return route.fulfill({ status: 202, json: { requestId } });
    const tracked = new URL(route.request().url()).searchParams.get('request') === requestId;
    return route.fulfill({ json: { online: true, evaluation: tracked ? evaluation : null } });
  });
  await page.goto('/demo');
  const panel = page.getByRole('region', { name: 'Funded Hedera evaluation' });
  await panel.getByRole('button', { name: 'Run evaluation' }).click();
  await expect(page).toHaveURL(new RegExp('evaluation=' + requestId));
  const review = panel.getByRole('link', { name: 'Review and sign exact terms' });
  await expect(review).toBeVisible();
  const url = new URL(await review.getAttribute('href'), page.url());
  expect([...url.searchParams.entries()]).toEqual(Object.entries({ manage: 'vault', owner: evaluation.decision.owner,
    vault: evaluation.decision.vault, decision: decisionId, evaluation: requestId }));
  evaluation.decision.status = 'approved';
  evaluation.decision.approval = { transactionId: 'test-owner-approval' };
  await expect(panel.getByText('approved', { exact: true })).toBeVisible();
  await expect(review).toHaveCount(0);
  evaluation.decision.status = 'settled';
  evaluation.decision.receipt = { transactionId, status: 'SUCCESS' };
  evaluation.phase = 'complete';
  await expect(panel.getByRole('link', { name: /Settlement receipt/ })).toHaveAttribute('href', 'https://hashscan.io/testnet/transaction/' + transactionId);
  await page.reload();
  await expect(panel.getByText(decisionId)).toBeVisible();
  await expect(panel.getByText('settled', { exact: true })).toBeVisible();
});

test('the desk distinguishes a fresh read and standing permission from an owner signing request', async ({ page }) => {
  const requestId = '9d12f925-0b62-4939-b02d-063c056fa028';
  const evaluation = { requestId, phase: 'queued', note: 'Refreshing market evidence after QUOTE_AGE.' };
  await page.route('**/api/desk/evaluations*', route => route.fulfill({ json: { online: true, evaluation } }));
  await page.goto('/demo');
  const panel = page.getByRole('region', { name: 'Funded Hedera evaluation' });
  await expect(panel.getByText('Refreshing evidence', { exact: true })).toBeVisible();
  Object.assign(evaluation, { phase: 'tracking', note: null, decision: { status: 'approved',
    owner: '0.0.11720073', vault: '0.0.11721194', proposal: { authorization: 'standing-reduction' } } });
  await expect(panel.getByText(/standing mandate covers this reduction/)).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Review and sign exact terms' })).toHaveCount(0);
});
