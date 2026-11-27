import { expect, test } from '@playwright/test';

// Runs against scripts/mock-llm.mjs: it offers the walkthrough for "how/import" questions and replies in text otherwise.
const panel = (page: import('@playwright/test').Page) => page.locator('journey-agent-root .panel');

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Demo shop helper' }).click();
});

test('the chat streams a text reply', async ({ page }) => {
  await page.getByRole('textbox', { name: 'Ask a question' }).fill('hello');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(panel(page).getByText('Ask me how to import contacts.')).toBeVisible();
});

test('an offer in the chat starts the walkthrough only after "Show me"', async ({ page }) => {
  await page.getByRole('textbox', { name: 'Ask a question' }).fill('How do I import contacts?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(panel(page).getByText('I can show you how on this page.')).toBeVisible();
  await expect(panel(page).getByText('4 steps · you stay in control')).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.locator('journey-agent-root .ring')).toHaveCount(0);

  await panel(page).getByRole('button', { name: 'Show me' }).click();
  await expect(page.locator('journey-agent-root .card').getByText('Step 1 of 4')).toBeVisible();
  await expect(panel(page)).toBeHidden();
});
