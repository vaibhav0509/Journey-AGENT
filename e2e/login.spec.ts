import { expect, test } from '@playwright/test';

const DASH = 'http://localhost:8787/dashboard';
// Own address for the login rate limit (the e2e server trusts X-Real-IP), so this doesn't share global-setup's budget.
test.use({ extraHTTPHeaders: { 'x-real-ip': '10.0.0.2' } });

test('sign up, get an empty workspace (others’ agents stay hidden), sign out, wrong password refused', async ({ page }) => {
  const email = `new-${Date.now()}@e2e.test`;
  await page.goto(DASH);
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toHaveCount(0); // no Google keys on the e2e server
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByLabel('Your name').fill('New Person');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('a long enough password');
  await page.getByRole('button', { name: 'Create account' }).click();

  await expect(page.getByRole('heading', { name: 'No agents yet' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ask about Vaibhav' })).toHaveCount(0); // the owner's agent
  const res = await page.request.get('http://localhost:8787/admin/v1/agents/vaibhav');
  expect(res.status()).toBe(404);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('not the password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('That email and password don’t match an account.');
  await page.getByLabel('Password').fill('a long enough password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'No agents yet' })).toBeVisible();
});
