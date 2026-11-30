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
  await page.getByLabel('What the bubble says in step 1').fill(narration);
  await page.getByRole('button', { name: 'Save walkthrough' }).click();
  await expect(page.getByText(`Saved as version ${before + 1}. It’s live now.`)).toBeVisible();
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

test('test chat answers in text and shows walkthrough offers', async ({ page }) => {
  await page.getByRole('tab', { name: 'Test chat' }).click();
  await page.getByLabel('Message').fill('hello');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.bubble.assistant').first()).toContainText('mock model');
  await page.getByLabel('Message').fill('How do I see his work?');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.bubble.assistant').nth(1).locator('.offer')).toContainText('Offers the walkthrough');
  await page.getByRole('button', { name: 'New chat' }).click();
  await expect(page.locator('.bubble')).toHaveCount(0);
});

test('design: the preview shows the real widget, and a saved look reaches the widget config', async ({ page, request }) => {
  await page.getByRole('tab', { name: 'Design' }).click();
  const preview = page.frameLocator('iframe[title="Widget preview"]');
  await expect(preview.getByRole('button', { name: 'Show me' })).toBeVisible(); // the sample conversation's offer
  await page.getByText('Side panel, left').click();
  await page.getByLabel('Greeting bubble').fill('Need a hand?');
  await expect(preview.getByText('Need a hand?')).toBeVisible();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Saved. It’s live now.')).toBeVisible();
  const look = (await (await request.get('http://localhost:8787/v1/agents/vaibhav/config')).json()).appearance;
  expect([look.layout, look.position, look.greeting]).toEqual(['panel', 'left', 'Need a hand?']);
  // Put it back for the other tests.
  await page.getByText('Window, right').click();
  await page.getByLabel('Greeting bubble').fill('');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Saved. It’s live now.')).toBeVisible();
});

test('record, test and save a walkthrough in the sandbox browser, with screenshots', async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  // Its own agent on localhost, so the widget tests' `demo` agent is untouched.
  const name = `Sandbox test ${Date.now()}`;
  const agentId = name.toLowerCase().replace(/ /g, '-');
  await page.getByRole('button', { name: 'New agent' }).click();
  await page.getByLabel('Name visitors see').fill(name);
  await page.getByLabel('Website it runs on').fill('localhost');
  await page.getByRole('button', { name: 'Create agent' }).click();
  await page.getByRole('tab', { name: /Walkthroughs/ }).click();
  await page.getByRole('button', { name: 'New walkthrough' }).click();
  await page.getByLabel('Title').fill('Open contacts');
  await page.getByLabel('Start page').fill('http://localhost:4173/');
  await page.getByRole('button', { name: 'Open the browser' }).click();

  const screen = page.getByLabel('Your website in the sandbox browser. Click and type here.');
  await expect(screen.locator('img')).toHaveAttribute('src', /^data:image\/jpeg/);
  await page.getByRole('button', { name: 'Record', exact: true }).click();
  // Where to click: the same pages in a browser with the sandbox's viewport.
  const ref = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const clickAt = async (refUrl: string, target: ReturnType<typeof ref.getByRole>) => {
    await ref.goto(refUrl);
    const b = (await target.boundingBox())!;
    const s = (await screen.boundingBox())!;
    await page.mouse.click(s.x + ((b.x + b.width / 2) * s.width) / 1280, s.y + ((b.y + b.height / 2) * s.height) / 800);
  };
  const cards = page.locator('.step-card');
  await clickAt('http://localhost:4173/', ref.getByRole('link', { name: 'Contacts' }).first());
  await expect(cards).toHaveCount(1);
  await clickAt('http://localhost:4173/contacts.html', ref.getByRole('link', { name: 'Import contacts' }));
  await expect(cards).toHaveCount(2);
  await ref.close();

  await expect(page.getByRole('button', { name: 'Save walkthrough' })).toBeDisabled();
  await page.getByLabel('What the bubble says in step 1').fill('Open your contacts.');
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(page.getByText('Every step played. You can save.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Screenshot of step 2' })).toBeVisible();
  await page.getByRole('button', { name: 'Save walkthrough' }).click();
  await expect(page.getByText('Saved as version 1. It’s live now.')).toBeVisible();

  const journey = await (await request.get(`http://localhost:8787/v1/agents/${agentId}/journeys/open-contacts`, { headers: { origin: 'http://localhost:4173' } })).json();
  expect(journey.steps.map((s: { selector: string }) => s.selector)).toEqual(['role=link[name="Contacts"]', '[data-testid="import-btn"]']);
  expect(journey.steps[0].narration).toBe('Open your contacts.');
  const shots = await (await request.get(`http://localhost:8787/admin/v1/agents/${agentId}/journeys/open-contacts/screenshots`, { headers: { authorization: `Bearer ${TOKEN}` } })).json();
  expect(Object.keys(shots)).toHaveLength(2);
  await page.getByRole('button', { name: 'Close the browser' }).click();
});

test('the record form says what is missing instead of a disabled button', async ({ page }) => {
  await page.getByRole('tab', { name: /Walkthroughs/ }).click();
  await page.getByRole('button', { name: 'New walkthrough' }).click();
  await page.getByRole('button', { name: 'Open the browser' }).click();
  await expect(page.getByRole('alert')).toHaveText('Give the walkthrough a title first; its id comes from the title.');
  await page.getByRole('button', { name: '← All walkthroughs' }).click();
});
