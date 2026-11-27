import { readFileSync } from 'node:fs';
import { expect, test, type Browser } from '@playwright/test';
import { parseJourney } from '../packages/step-format/src/index.ts';
import { Recording } from '../packages/recorder/src/record.ts';
import { passed, prepareReplay, replayJourney } from '../packages/recorder/src/replay.ts';

const SITE = 'http://localhost:4173/';
const demo = parseJourney(JSON.parse(readFileSync(new URL('../apps/server/agents/demo/journeys/import-contacts.json', import.meta.url), 'utf8')));

async function replay(browser: Browser, journey = demo) {
  const context = await browser.newContext();
  await prepareReplay(context);
  const page = await context.newPage();
  const results = await replayJourney(page, journey, SITE);
  return { results, page, context };
}

test('records clicks, typing and Enter as steps; never typed values or password fields', async ({ browser }) => {
  const recording = new Recording({ journeyId: 'import-contacts', title: 'Import contacts', startUrl: SITE });
  const context = await browser.newContext();
  await recording.attach(context);
  const page = await context.newPage();
  await page.goto(SITE);

  await page.getByRole('link', { name: 'Contacts', exact: true }).click();
  await page.getByTestId('import-btn').click();
  await page.getByLabel('List name').fill('Secret list');
  await page.getByLabel('List name').press('Enter');
  await page.evaluate(() => document.body.append(Object.assign(document.createElement('input'), { type: 'password', id: 'pw' })));
  await page.locator('#pw').fill('hunter2');
  await page.locator('#pw').press('Enter');
  await page.locator('#pw').press('Tab');
  await page.getByRole('button', { name: 'Confirm import' }).click();

  await expect.poll(() => recording.steps.length).toBe(5);
  const draft = recording.draft();
  expect(draft.steps.map((s) => [s.type, s.selector, s.destructive, s.url_pattern])).toEqual([
    ['click', 'role=link[name="Contacts"]', false, '/'],
    ['click', '[data-testid="import-btn"]', false, '/contacts.html'],
    ['type', '#list-name', false, '/import.html'],
    ['press', '#list-name', false, '/import.html'],
    ['click', '#confirm', true, '/import.html'],
  ]);
  expect(draft.steps[2].value_source).toEqual({ kind: 'ask_visitor' });
  expect(draft.steps[4].fallback_selectors).toContain('role=button[name="Confirm import"]');
  expect(JSON.stringify(draft)).not.toMatch(/Secret list|hunter2/);
  await context.close();

  // The recording replays cleanly, and the destructive confirm is only located.
  const { results, page: replayPage, context: replayContext } = await replay(browser, draft);
  expect(passed(draft, results)).toBe(true);
  expect(results.at(-1)?.note).toBe('found; not performed (destructive)');
  await expect(replayPage.getByText(/Imported into/)).toHaveCount(0);
  await replayContext.close();
});

test('the recording bar: Pause stops capture, Undo removes the last step', async ({ browser }) => {
  const recording = new Recording({ journeyId: 'x', title: 'x', startUrl: SITE });
  const context = await browser.newContext();
  await recording.attach(context);
  const page = await context.newPage();
  await page.goto(`${SITE}contacts.html`);
  const bar = page.locator('journey-recorder-root');

  await page.getByRole('button', { name: 'Add contact' }).click();
  await expect(bar.getByText('Recording · 1 steps')).toBeVisible();
  await bar.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('button', { name: 'Add contact' }).click();
  await expect(bar.getByText('Paused · 1 steps')).toBeVisible();
  await bar.getByRole('button', { name: 'Resume' }).click();
  await bar.getByRole('button', { name: 'Undo last' }).click();
  await expect(bar.getByText('Recording · 0 steps')).toBeVisible();
  expect(recording.steps).toHaveLength(0);

  await bar.getByRole('button', { name: 'Finish' }).click();
  await recording.finished; // resolves when the author presses Finish
  await context.close();
});

test('replay: the published demo journey passes', async ({ browser }) => {
  const { results, context } = await replay(browser);
  expect(results.map((r) => r.ok)).toEqual([true, true, true, true]);
  expect(results.every((r) => r.matched === 'main')).toBe(true);
  await context.close();
});

test('replay: a broken main selector falls back, a missing element fails and stops', async ({ browser }) => {
  const steps = demo.steps.map((s) => ({ ...s, timeout_ms: 1000 }));
  steps[1] = { ...steps[1], selector: '[data-testid=gone]' };
  steps[2] = { ...steps[2], selector: '#gone', fallback_selectors: [] };
  const { results, context } = await replay(browser, { ...demo, steps });
  expect(results[1]).toMatchObject({ ok: true, matched: 'fallback 1', note: 'main selector no longer matches' });
  expect(results[2]).toMatchObject({ ok: false, note: 'element not found' });
  expect(results).toHaveLength(3); // on_fail "stop": the last step is not run
  await context.close();
});
