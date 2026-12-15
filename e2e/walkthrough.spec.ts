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

test('do it for me does one step per press and never the destructive step', async ({ page }) => {
  await page.getByRole('button', { name: 'Show me' }).click();
  const drive = () => page.locator('journey-agent-root .card').getByRole('button', { name: 'Do it for me' }).click();

  await drive();
  await expect(page).toHaveURL(/contacts\.html/);
  await expect(text(page, 'Step 2 of 4')).toBeVisible();
  await page.waitForTimeout(1500); // driving would have clicked Import by now
  await expect(page).toHaveURL(/contacts\.html/);

  await drive();
  await expect(page).toHaveURL(/import\.html/);
  await expect(text(page, 'Step 3 of 4')).toBeVisible();
  await drive();
  await expect(page.getByLabel('List name')).toHaveValue('Newsletter');
  await expect(text(page, 'Step 4 of 4 · you do this one')).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(page.getByText(/Imported into/)).toHaveCount(0);
});

test('a click away from the highlighted item is ignored and the step stays', async ({ page }) => {
  await page.getByRole('button', { name: 'Show me' }).click();
  await expect(text(page, 'Step 1 of 4')).toBeVisible();
  // Right edge of the heading: the step bubble covers its left side.
  await page.getByRole('heading', { name: 'Welcome to the demo shop' }).click({ position: { x: 600, y: 10 } });
  await expect(text(page, 'Step 1 of 4')).toBeVisible();
});

test('Stop leaves a Paused card that picks up where it left off', async ({ page }) => {
  await page.getByRole('button', { name: 'Show me' }).click();
  await expect(text(page, 'Step 1 of 4')).toBeVisible();
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(text(page, 'Paused')).toBeVisible();
  await expect(text(page, /step 1 of 4/)).toBeVisible();

  await page.getByRole('button', { name: 'Pick up where we left off' }).click();
  await expect(text(page, 'Step 1 of 4')).toBeVisible();
});

test('a visitor who jumps ahead gets an offer to continue from the step that page belongs to', async ({ page }) => {
  await page.getByRole('button', { name: 'Show me' }).click();
  await page.getByRole('link', { name: 'Contacts', exact: true }).click();
  await expect(text(page, 'Step 2 of 4')).toBeVisible();
  await page.goto('/import.html'); // skips step 2; the saved walkthrough resumes at step 2 and can't find it
  await expect(text(page, 'Looks like you moved on')).toBeVisible({ timeout: 15_000 });
  await expect(text(page, /step 3 of 4/)).toBeVisible();
  await expect(text(page, /Step \d of 4 ·/)).toHaveCount(0); // nothing plays until the click

  await page.getByRole('button', { name: 'Continue from here' }).click();
  await expect(text(page, 'Step 3 of 4')).toBeVisible();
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

test('started from another page, it first goes to the start page, then plays', async ({ page }) => {
  // Give the journey a start page and make step 1 belong to it, as the Brevo journeys do.
  await page.route('**/journeys/import-contacts', async (route) => {
    const journey = await (await route.fetch()).json();
    journey.start_url = new URL('/', page.url()).href;
    journey.steps[0].url_pattern = '/';
    await route.fulfill({ json: journey });
  });
  await page.goto('/contacts.html');
  await page.getByRole('button', { name: 'Open Demo shop helper' }).waitFor(); // the widget is ready once its launcher shows
  await page.evaluate(() => (window as unknown as { JourneyAgent: { startJourney(id: string): void } }).JourneyAgent.startJourney('import-contacts'));
  await page.getByRole('button', { name: 'Show me' }).click();

  await expect(page).not.toHaveURL(/contacts\.html/);
  await expect(text(page, 'Step 1 of 4')).toBeVisible();
});

test('an old "Do it for me" session comes back as guide mode and does not click by itself', async ({ page }) => {
  await page.getByRole('button', { name: 'Show me' }).click();
  await expect(text(page, 'Step 1 of 4')).toBeVisible();
  // Pretend the visitor pressed "Do it for me" a minute ago, then left.
  await page.evaluate(() => {
    const p = JSON.parse(sessionStorage.getItem('journey-agent:progress')!);
    sessionStorage.setItem('journey-agent:progress', JSON.stringify({ ...p, mode: 'drive', at: Date.now() - 60_000 }));
  });
  await page.reload();

  await expect(text(page, 'Step 1 of 4')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Do it for me' })).toBeVisible(); // guide mode offers it again
  await page.waitForTimeout(1500); // drive mode would have clicked Contacts by now
  await expect(page).not.toHaveURL(/contacts\.html/);
});

test('started from another page, it clicks the start_click item (Home) before playing', async ({ page }) => {
  await page.route('**/journeys/import-contacts', async (route) => {
    const journey = await (await route.fetch()).json();
    journey.start_url = new URL('/index.html', page.url()).href; // where the demo's Home link goes
    journey.start_click = 'role=link[name="Home"]';
    journey.steps[0].url_pattern = '/index.html';
    await route.fulfill({ json: journey });
  });
  // The widget's own click is not trusted; a plain load of the start page would leave no mark.
  await page.addInitScript(() => document.addEventListener('click', (e) => {
    if (!e.isTrusted && (e.target as Element).closest('a')?.textContent?.trim() === 'Home') sessionStorage.setItem('homeClicked', '1');
  }, true));
  await page.goto('/contacts.html');
  await page.getByRole('button', { name: 'Open Demo shop helper' }).waitFor();
  await page.evaluate(() => (window as unknown as { JourneyAgent: { startJourney(id: string): void } }).JourneyAgent.startJourney('import-contacts'));
  await page.getByRole('button', { name: 'Show me' }).click();

  await expect(page).not.toHaveURL(/contacts\.html/);
  await expect(text(page, 'Step 1 of 4')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('homeClicked'))).toBe('1');
});
