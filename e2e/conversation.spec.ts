import { expect, test } from '@playwright/test';

// The demo agent's /config is rewritten here, so the other widget tests keep the plain demo agent.
const panel = (page: import('@playwright/test').Page) => page.locator('journey-agent-root .panel');

test.beforeEach(async ({ page }) => {
  await page.route('**/v1/agents/demo/config', async (route) => {
    const config = await (await route.fetch()).json();
    await route.fulfill({
      json: {
        ...config,
        default_mode: 'drive',
        appearance: { ...config.appearance, greeting: 'Need a hand?' },
        conversation: {
          starters: ['Welcome to the demo shop.'],
          suggestions: ['How do I import contacts?'],
          pages: [],
          checklist: { title: 'New here?', items: [{ label: 'Import your contacts', journey_id: 'import-contacts' }] },
        },
      },
    });
  });
});

test('opening messages, a suggested question, and "Do it for me" leading the offer', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Demo shop helper' }).click();
  await expect(panel(page).getByText('Welcome to the demo shop.')).toBeVisible();
  await expect(panel(page).getByText('0 of 1 done')).toBeVisible();
  await panel(page).getByRole('button', { name: 'How do I import contacts?' }).click();
  await expect(panel(page).getByRole('button', { name: 'How do I import contacts?' })).toHaveCount(0); // suggestions go once used
  const offer = panel(page).locator('.offer');
  await expect(offer.getByRole('button')).toHaveText(['Do it for me', 'Show me', 'No thanks']);
  await page.waitForTimeout(300);
  await expect(page.locator('journey-agent-root .ring')).toHaveCount(0); // still nothing moves before a click
});

test('a checklist item offers its walkthrough; finished ones are ticked', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Demo shop helper' }).click();
  await panel(page).getByRole('button', { name: 'Import your contacts' }).click();
  await expect(panel(page).locator('.offer').getByText('4 steps · you stay in control')).toBeVisible();
  await panel(page).getByRole('button', { name: 'Show me' }).click();
  await expect(page.locator('journey-agent-root .card').getByText('Step 1 of 4')).toBeVisible();

  await page.evaluate(() => localStorage.setItem('journey-agent:done:demo', '["import-contacts"]'));
  await page.reload();
  await page.getByRole('button', { name: 'Open Demo shop helper' }).click();
  await expect(panel(page).getByText('1 of 1 done')).toBeVisible();
});

test('the greeting closes when the chat opens; an expired chat starts a new one instead of an error', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => sessionStorage.setItem('journey-agent:chat:demo', 'expired-token'));
  await page.reload();
  await expect(page.locator('journey-agent-root .greet')).toBeVisible();
  await page.getByRole('button', { name: 'Open Demo shop helper' }).click();
  await expect(page.locator('journey-agent-root .greet')).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Ask a question' }).fill('hello');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(panel(page).getByText('Ask me how to import contacts.')).toBeVisible();
});
