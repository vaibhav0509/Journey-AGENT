import { expect, test } from '@playwright/test';

// The API serves the built dashboard; playwright.config.ts gives it this token and the memory store.
// These tests change the `vaibhav` agent only: the widget tests use `demo` at the same time.
const TOKEN = 'e2e-admin-token-0123456789abcdef0123';
const DASH = 'http://localhost:8787/dashboard';

test.beforeEach(async ({ page }) => {
  await page.goto(DASH);
  await page.getByLabel('Admin token').fill(TOKEN);
  await page.getByRole('button', { name: 'Open dashboard' }).click();
  await page.getByRole('link', { name: 'Ask about Vaibhav' }).click();
});

test('a wrong token is refused', async ({ page }) => {
  await page.getByRole('button', { name: 'Lock dashboard' }).click();
  await page.getByLabel('Admin token').fill('wrong');
  await page.getByRole('button', { name: 'Open dashboard' }).click();
  await expect(page.getByRole('alert')).toHaveText('That token doesn’t match ADMIN_TOKEN on the server.');
});

test('editing a walkthrough step is live for the widget, with a new version', async ({ page, request }) => {
  const url = 'http://localhost:8787/v1/agents/vaibhav/journeys/see-work';
  const before = (await (await request.get(url)).json()).version;
  const narration = `Scroll down to his work first (${Date.now()}).`;
  await page.getByRole('tab', { name: /Walkthroughs/ }).click();
  await page.getByRole('button', { name: /See Vaibhav's featured project/ }).click();
  await page.locator('.stop-head').first().click();
  await page.getByLabel('What the bubble says').fill(narration);
  await page.getByRole('button', { name: 'Save walkthrough' }).click();
  await expect(page.getByText(`Version ${before + 1}, live.`)).toBeVisible();
  const journey = await (await request.get(url)).json();
  expect(journey.version).toBe(before + 1);
  expect(journey.steps[0].narration).toBe(narration);
});

test('turning the agent off needs a confirm and hides the widget', async ({ page, request }) => {
  await page.getByRole('button', { name: 'Turn off' }).click();
  await page.getByRole('button', { name: 'Turn off now' }).click();
  await expect(page.getByRole('button', { name: 'Turn on' })).toBeVisible();
  expect((await (await request.get('http://localhost:8787/v1/agents/vaibhav/config')).json()).enabled).toBe(false);
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByRole('button', { name: 'Turn off' })).toBeVisible();
  expect((await (await request.get('http://localhost:8787/v1/agents/vaibhav/config')).json()).enabled).toBe(true);
});
