import { expect, test, type Page } from '@playwright/test';

// Widget text inside its cards: the screen-reader live region repeats the bubble text.
const text = (page: Page, value: string | RegExp) => page.locator('journey-agent-root .card').getByText(value);

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'How do I import contacts?' }).click();
});

test('guide mode: nothing moves until the visitor accepts, then each step waits for them', async ({ page }) => {
  await expect(text(page, '4 steps · you stay in control')).toBeVisible();
  await expect(text(page, /Step \d of 4/)).toHaveCount(0);

  await page.getByRole('button', { name: 'Show me' }).click();
  await expect(text(page, 'Step 1 of 4')).toBeVisible();
  await page.getByRole('link', { name: 'Contacts', exact: true }).click();

  await expect(page).toHaveURL(/contacts\.html/);
  await expect(text(page, 'Step 2 of 4')).toBeVisible();
  await page.getByTestId('import-btn').click();

  await expect(text(page, 'Step 3 of 4')).toBeVisible();
  await page.getByLabel('List name').fill('VIP');
  await page.getByLabel('List name').press('Tab');

  await expect(text(page, 'Step 4 of 4 · you do this one')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm import' }).click();
  await expect(page.getByText('Imported into VIP')).toBeVisible();
  await expect(text(page, 'Done: Import contacts from CSV.')).toBeVisible();
});

test('do it for me: the widget acts across pages but never clicks the destructive step', async ({ page }) => {
  await page.getByRole('button', { name: 'Show me' }).click();
  await page.getByRole('button', { name: 'Do it for me' }).click();

  await expect(page).toHaveURL(/import\.html/);
  await expect(page.getByLabel('List name')).toHaveValue('Newsletter');
  await expect(text(page, 'Step 4 of 4 · you do this one')).toBeVisible();
  await expect(text(page, /I won't do this one for you\./)).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(page.getByText(/Imported into/)).toHaveCount(0);
});

test('a click off the route ends the walkthrough and it does not resume', async ({ page }) => {
  await page.getByRole('button', { name: 'Show me' }).click();
  await expect(text(page, 'Step 1 of 4')).toBeVisible();
  // Right edge of the heading: the step bubble covers its left side.
  await page.getByRole('heading', { name: 'Welcome to the demo shop' }).click({ position: { x: 600, y: 10 } });
  await expect(text(page, /Step \d of 4/)).toHaveCount(0);
  await page.reload();
  await page.waitForTimeout(500);
  await expect(text(page, /Step \d of 4/)).toHaveCount(0);
});

test('Stop ends the walkthrough', async ({ page }) => {
  await page.getByRole('button', { name: 'Show me' }).click();
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(text(page, /Step \d of 4/)).toHaveCount(0);
});

test.describe('narrow screen', () => {
  test.use({ viewport: { width: 400, height: 800 } });

  test('shows the journey as a numbered list, with no cursor', async ({ page }) => {
    await page.getByRole('button', { name: 'Show me' }).click();
    await expect(text(page, 'Give your list a name.')).toBeVisible();
    await expect(text(page, /Step \d of 4/)).toHaveCount(0);
  });
});
