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
  // "Show me": the visitor does each step, or presses Next; no Do it for me.
  await expect(page.locator('journey-agent-root .card').getByRole('button')).toHaveText(['Stop', 'Next']);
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

// Chosen on the chat's offer, which leads with Do it for me when the agent's default mode is drive (config rewritten here).
async function startDriving(page: Page) {
  await page.route('**/v1/agents/demo/config', async (route) => {
    const config = await (await route.fetch()).json();
    await route.fulfill({ json: { ...config, default_mode: 'drive', conversation: { starters: [], suggestions: ['How do I import contacts?'], pages: [], checklist: { title: '', items: [] } } } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Demo shop helper' }).click();
  await page.locator('journey-agent-root .panel').getByRole('button', { name: 'How do I import contacts?' }).click();
  await page.locator('journey-agent-root .offer').getByRole('button', { name: 'Do it for me' }).click();
}

test('do it for me: the agent clicks through by itself, the visitor only watches, and the destructive step stays theirs', async ({ page }) => {
  await startDriving(page);
  const card = page.locator('journey-agent-root .card');

  // Nobody touches the page from here: it goes Contacts, Import, fills the name on its own.
  await expect(page).toHaveURL(/contacts\.html/, { timeout: 10_000 });
  await expect(page).toHaveURL(/import\.html/, { timeout: 10_000 });
  await expect(page.getByLabel('List name')).toHaveValue('Newsletter', { timeout: 10_000 });

  // The last step sends the import: the widget never does that one. Only Stop, and it waits.
  await expect(text(page, 'Step 4 of 4 · you do this one')).toBeVisible();
  await expect(card.getByRole('button')).toHaveText(['Stop']);
  await page.waitForTimeout(1500);
  await expect(page.getByText(/Imported into/)).toHaveCount(0);

  await page.getByRole('button', { name: 'Confirm import' }).click(); // the visitor does it
  await expect(page.getByText('Imported into Newsletter')).toBeVisible();
  await expect(text(page, 'Done: Import contacts from CSV.')).toBeVisible();
});

test('do it for me: while it drives the bubble shows only Stop, and the visitor touching the page takes over', async ({ page }) => {
  await startDriving(page);
  const card = page.locator('journey-agent-root .card');
  await expect(page).toHaveURL(/contacts\.html/, { timeout: 10_000 });
  await expect(text(page, 'Step 2 of 4 · doing it for you')).toBeVisible();
  await expect(card.getByRole('button')).toHaveText(['Stop']); // running by itself: only Stop

  await page.keyboard.press('Shift'); // the visitor takes over
  await expect(card.getByRole('button')).toHaveText(['Stop', 'Do it for me']);
  await page.waitForTimeout(3000); // driving would have clicked Import by now
  await expect(page).toHaveURL(/contacts\.html/);

  await card.getByRole('button', { name: 'Do it for me' }).click(); // handing it back
  await expect(page).toHaveURL(/import\.html/, { timeout: 10_000 });
});

test('Show me: Next only moves the walkthrough on, it never clicks the item', async ({ page }) => {
  await page.getByRole('button', { name: 'Show me' }).click();
  await expect(text(page, 'Step 1 of 4')).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();
  // Step 2 is on the Contacts page, which nothing opened: Next answers at once with a "looking" card (never a bubble that seems stuck)...
  await expect(text(page, 'Looking for it on this page…')).toBeVisible({ timeout: 2000 });
  await expect(page.locator('journey-agent-root .card').getByRole('button')).toHaveText(['Stop']);
  // ...and then says it couldn't find it.
  await expect(text(page, /can't find the next step/)).toBeVisible({ timeout: 15_000 });
  await expect(page).not.toHaveURL(/contacts\.html/);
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
    sessionStorage.setItem('journey-agent:progress', JSON.stringify({ ...p, mode: 'drive', assist: 'drive', at: Date.now() - 60_000 }));
  });
  await page.reload();

  await expect(text(page, 'Step 1 of 4')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Do it for me' })).toBeVisible(); // still a Do it for me session, but it waits for a press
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
