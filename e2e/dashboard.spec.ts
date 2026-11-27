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

test('record, replay and publish a walkthrough in the remote sandbox', async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  // Its own agent on localhost, so the widget tests' `demo` agent is untouched.
  const name = `Sandbox test ${Date.now()}`;
  const agentId = name.toLowerCase().replace(/ /g, '-');
  await page.getByRole('button', { name: 'New agent' }).click();
  await page.getByLabel('Name visitors see').fill(name);
  await page.getByLabel('Website it runs on').fill('localhost');
  await page.getByRole('button', { name: 'Create agent' }).click();
  await page.getByRole('tab', { name: /Walkthroughs/ }).click();
  await page.getByRole('button', { name: 'Record a walkthrough' }).click();
  await page.getByLabel('Title').fill('Open contacts');
  await page.getByLabel('Start page').fill('http://localhost:4173/');
  await page.getByRole('button', { name: 'Start recording' }).click();

  const screen = page.getByLabel('Your website in the sandbox browser. Click and type here.');
  await expect(screen.locator('img')).toHaveAttribute('src', /^data:image\/jpeg/);
  // Where to click: the same pages in a browser with the sandbox's viewport.
  const ref = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const clickAt = async (refUrl: string, target: ReturnType<typeof ref.getByRole>) => {
    await ref.goto(refUrl);
    const b = (await target.boundingBox())!;
    const s = (await screen.boundingBox())!;
    await page.mouse.click(s.x + ((b.x + b.width / 2) * s.width) / 1280, s.y + ((b.y + b.height / 2) * s.height) / 800);
  };
  await clickAt('http://localhost:4173/', ref.getByRole('link', { name: 'Contacts' }).first());
  await expect(page.getByRole('heading', { name: '1 step' })).toBeVisible();
  await clickAt('http://localhost:4173/contacts.html', ref.getByRole('link', { name: 'Import contacts' }));
  await expect(page.getByRole('heading', { name: '2 steps' })).toBeVisible();
  await ref.close();

  await page.getByRole('button', { name: 'Finish recording' }).click();
  await page.getByRole('button', { name: 'Replay to check' }).click();
  await expect(page.getByText('Every step was found. Publishing makes it live.')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Publish walkthrough' }).click();
  await expect(page.getByRole('button', { name: /Open contacts/ })).toBeVisible();

  const journey = await (await request.get(`http://localhost:8787/v1/agents/${agentId}/journeys/open-contacts`, { headers: { origin: 'http://localhost:4173' } })).json();
  expect(journey.steps.map((s: { selector: string }) => s.selector)).toEqual(['role=link[name="Contacts"]', '[data-testid="import-btn"]']);
});
