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
  const mark = panel(page).locator('.mark');
  await expect(mark).toHaveText('made by vaibhav0509'); // the author's mark: there, but invisible until selected
  await expect(mark).toHaveCSS('color', 'rgba(0, 0, 0, 0)');
  await expect(mark).toHaveAttribute('aria-hidden', 'true');
  await panel(page).getByRole('button', { name: 'How do I import contacts?' }).click();
  await expect(panel(page).getByRole('button', { name: 'How do I import contacts?' })).toHaveCount(0); // suggestions go once used
  const offer = panel(page).locator('.offer');
  await expect(offer.getByRole('button')).toHaveText(['Do it for me', 'Show me', 'No thanks']);
  await page.waitForTimeout(300);
  await expect(page.locator('journey-agent-root .ring')).toHaveCount(0); // still nothing moves before a click
});

test('a checklist card starts its walkthrough in guide mode; finished ones are ticked', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Demo shop helper' }).click();
  await expect(panel(page).getByText('Go to Contacts, start an import, name the list and confirm.')).toBeVisible(); // the card shows its description
  await panel(page).getByRole('button', { name: 'Import your contacts' }).click();
  await expect(page.locator('journey-agent-root .card').getByText('Step 1 of 4')).toBeVisible(); // no offer card first
  await page.waitForTimeout(1500); // the agent's default is Do it for me, but a card never drives
  await expect(page).not.toHaveURL(/contacts\.html/);
  await expect(page.locator('journey-agent-root .card').getByRole('button', { name: 'Do it for me' })).toBeVisible();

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

test('cited knowledge shows as sources under the reply; only web addresses become links', async ({ page }) => {
  // The reply is faked here, so the demo agent needs no knowledge of its own.
  await page.route('**/v1/chat/message', (route) => route.fulfill({
    headers: { 'content-type': 'text/event-stream', 'access-control-allow-origin': '*' },
    body: [
      { type: 'text', text: 'Refunds take five days [1].' },
      { type: 'sources', sources: [{ title: 'Refund FAQ', url: 'https://shop.test/faq' }, { title: 'policy.pdf', url: null }, { title: 'Bad', url: 'javascript:alert(1)' }] },
      { type: 'done' },
    ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''),
  }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Demo shop helper' }).click();
  await page.getByRole('textbox', { name: 'Ask a question' }).fill('refunds?');
  await page.getByRole('button', { name: 'Send' }).click();
  const sources = panel(page).locator('.sources');
  await expect(sources).toHaveText('Sources: Refund FAQ, policy.pdf, Bad');
  await expect(sources.getByRole('link')).toHaveCount(1);
  await expect(sources.getByRole('link', { name: 'Refund FAQ' })).toHaveAttribute('href', 'https://shop.test/faq');
});

test('voice: a spoken question is sent and its reply read aloud; off by default', async ({ page }) => {
  // The browser's speech is faked: headless Chromium has no microphone, and nothing may really play.
  await page.addInitScript(() => {
    const w = window as any;
    w.spoken = [];
    w.SpeechRecognition = class {
      onresult: any; onend: any; onerror: any;
      start() {
        setTimeout(() => this.onresult({ results: [Object.assign([{ transcript: 'hel' }], { isFinal: false })] }), 50);
        setTimeout(() => (this.onresult({ results: [Object.assign([{ transcript: 'hello' }], { isFinal: true })] }), this.onend()), 100);
      }
      stop() { this.onend(); }
    };
    speechSynthesis.speak = (u: SpeechSynthesisUtterance) => void w.spoken.push(u.text);
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Demo shop helper' }).click();
  await expect(panel(page).getByRole('button', { name: 'Speak your question' })).toHaveCount(0); // voice is off for this agent

  await page.route('**/v1/agents/demo/config', async (route) => {
    const config = await (await route.fetch()).json();
    await route.fulfill({ json: { ...config, conversation: { ...config.conversation, voice: true } } });
  });
  await page.reload();
  await page.getByRole('button', { name: 'Open Demo shop helper' }).click();
  const speaker = panel(page).getByRole('button', { name: 'Read replies aloud' });
  await expect(speaker).toHaveAttribute('aria-pressed', 'false');
  await panel(page).getByRole('button', { name: 'Speak your question' }).click();
  await expect(panel(page).locator('.msg.user')).toHaveText('hello');
  await expect(panel(page).getByText('Ask me how to import contacts.')).toBeVisible();
  await expect(speaker).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(() => (window as any).spoken)).toEqual(['Hi! I am the demo assistant running on a mock model. Ask me how to import contacts.']);

  await speaker.click(); // turned off: typed questions are not read
  await page.getByRole('textbox', { name: 'Ask a question' }).fill('hello again');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(panel(page).getByText('Ask me how to import contacts.')).toHaveCount(2);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as any).spoken)).toHaveLength(1);
});
