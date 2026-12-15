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
  await expect(page.locator('journey-agent-root .card').getByRole('button')).toHaveText(['Stop', 'Next']); // a card starts guide mode: Stop and Next, no Do it for me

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

test('voice: walkthrough steps are read aloud only while the visitor has read-aloud on', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any;
    w.spoken = [];
    speechSynthesis.speak = (u: SpeechSynthesisUtterance) => void w.spoken.push(u.text);
  });
  await page.route('**/v1/agents/demo/config', async (route) => {
    const config = await (await route.fetch()).json();
    await route.fulfill({ json: { ...config, conversation: { ...config.conversation, voice: true } } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'How do I import contacts?' }).click(); // the demo page's own button
  await page.getByRole('button', { name: 'Show me' }).click();
  await expect(page.locator('journey-agent-root .card').getByText('Step 1 of 4')).toBeVisible();
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as any).spoken), 'off by default: silent').toEqual([]);

  await page.getByRole('button', { name: 'Open Demo shop helper' }).click();
  await panel(page).getByRole('button', { name: 'Read replies aloud' }).click(); // the visitor turns it on
  await page.getByRole('link', { name: 'Contacts', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).spoken)).toContain('Click Import contacts to start.');
});

// The server voice: the widget records, our /v1/voice/* endpoints do the speech (stubbed here; the server has its own tests).
async function serverVoicePage(page: import('@playwright/test').Page, speak: { status: number }) {
  await page.addInitScript(() => {
    const w = window as any;
    w.played = 0;
    w.browserSpoke = [];
    // Headless Chromium has no microphone: a fake one that records "audio" for a moment, and a fake audio player.
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => ({ getTracks: () => [] }) }, configurable: true });
    w.MediaRecorder = class {
      static isTypeSupported() { return true; }
      state = 'inactive'; mimeType = 'audio/webm'; ondataavailable: any; onstop: any;
      start() { this.state = 'recording'; setTimeout(() => this.stop(), 150); }
      stop() { if (this.state === 'inactive') return; this.state = 'inactive'; this.ondataavailable({ data: new Blob(['abc']) }); this.onstop(); }
    };
    w.Audio = class { onended: any; onerror: any; pause() {} play() { w.played++; return Promise.resolve(); } };
    speechSynthesis.speak = (u: SpeechSynthesisUtterance) => void w.browserSpoke.push(u.text);
  });
  const seen = { transcribeType: '', spoken: [] as string[] };
  await page.route('**/v1/agents/demo/config', async (route) => {
    const config = await (await route.fetch()).json();
    await route.fulfill({ json: { ...config, server_voice: true, conversation: { ...config.conversation, voice: true } } });
  });
  await page.route('**/v1/voice/transcribe', async (route) => {
    seen.transcribeType = route.request().headers()['content-type'];
    await route.fulfill({ json: { text: 'hello' } });
  });
  await page.route('**/v1/voice/speak', async (route) => {
    seen.spoken.push(route.request().postDataJSON().text);
    if (speak.status !== 200) return route.fulfill({ status: speak.status, json: { error: 'Voice is not available right now' } });
    await route.fulfill({ status: 200, contentType: 'audio/mpeg', body: Buffer.from([1, 2, 3]) });
  });
  return seen;
}

test('server voice: a recorded question goes to the server, its reply comes back as audio', async ({ page }) => {
  const seen = await serverVoicePage(page, { status: 200 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Demo shop helper' }).click();
  await panel(page).getByRole('button', { name: 'Speak your question' }).click();
  await expect(panel(page).locator('.msg.user')).toHaveText('hello'); // what the server heard is sent like a typed question
  await expect(panel(page).getByText('Ask me how to import contacts.')).toBeVisible();
  expect(seen.transcribeType).toBe('audio/webm');
  await expect.poll(() => seen.spoken).toEqual(['Hi! I am the demo assistant running on a mock model. Ask me how to import contacts.']);
  await expect.poll(() => page.evaluate(() => (window as any).played)).toBe(1);
  expect(await page.evaluate(() => (window as any).browserSpoke), 'the server voice, not the browser voice').toEqual([]);
});

test('server voice: when the server voice fails, the reply is read with the browser voice instead', async ({ page }) => {
  await serverVoicePage(page, { status: 502 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Demo shop helper' }).click();
  await panel(page).getByRole('button', { name: 'Speak your question' }).click();
  await expect(panel(page).getByText('Ask me how to import contacts.')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).browserSpoke)).toEqual(['Hi! I am the demo assistant running on a mock model. Ask me how to import contacts.']);
  expect(await page.evaluate(() => (window as any).played)).toBe(0);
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
