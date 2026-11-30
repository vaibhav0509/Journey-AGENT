// Replays a journey in a Playwright page and reports each step (plan 5.4 step 4: replay is required before publish).
import { readFile } from 'node:fs/promises';
import type { BrowserContext, ElementHandle, Page } from '@playwright/test';
import type { JourneyVersion, Step } from '@journey-agent/step-format';

export interface StepResult {
  id: string;
  narration: string;
  ok: boolean;
  /** "main", "fallback 1", … or "-" when nothing was found. */
  matched: string;
  note?: string;
  ms: number;
}

// Placeholder for fields the visitor fills in themselves; replay must still type something to continue.
const TEST_VALUE = 'test';

export async function prepareReplay(context: BrowserContext) {
  await context.addInitScript({ content: await readFile(new URL('../dist/replay.js', import.meta.url), 'utf8') });
}

async function find(page: Page, step: Step): Promise<{ el: ElementHandle<Element>; selector: string } | null> {
  // The page may navigate under us after the previous click; retry once on a fresh document.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await page.evaluateHandle((s) => window.__jaFind!(s, new AbortController().signal), step);
      if (await handle.evaluate((r) => r === null)) return null;
      const el = (await handle.getProperty('el')).asElement() as ElementHandle<Element> | null;
      if (!el) return null;
      return { el, selector: (await (await handle.getProperty('selector')).jsonValue()) as string };
    } catch (error) {
      if (attempt || !/context was destroyed|navigat/i.test(String(error))) throw error;
      await page.waitForLoadState('domcontentloaded');
    }
  }
  return null;
}

/** Plays every step. Destructive steps are only located, never performed. Stops at a failed "stop" step. */
export async function replayJourney(
  page: Page, journey: JourneyVersion, baseUrl: string,
  /** Called once a step's element is found, before it is used (the sandbox takes screenshots here). */
  onFound?: (step: Step, el: ElementHandle<Element>) => Promise<void>,
): Promise<StepResult[]> {
  const results: StepResult[] = [];
  await page.goto(new URL(journey.start_url ?? '/', baseUrl).href);
  for (const step of journey.steps) {
    const started = Date.now();
    const result: StepResult = { id: step.id, narration: step.narration, ok: true, matched: '-', ms: 0 };
    try {
      if (step.type === 'goto') {
        await page.goto(new URL(step.url!, page.url()).href);
        result.matched = 'url';
      } else {
        const found = await find(page, step);
        if (!found) {
          result.ok = false;
          result.note = 'element not found';
        } else {
          const index = [step.selector, ...step.fallback_selectors].indexOf(found.selector);
          result.matched = index === 0 ? 'main' : `fallback ${index}`;
          if (index > 0) result.note = 'main selector no longer matches';
          await onFound?.(step, found.el).catch(() => {}); // a missing screenshot never fails a replay
          if (step.destructive) {
            result.note = 'found; not performed (destructive)';
          } else if (step.type === 'click') {
            try {
              await found.el.click({ timeout: step.timeout_ms });
            } catch (error) {
              // Elements that never stop animating (mascots, marquees) fail Playwright's stability wait; a person just clicks them.
              if (!/not stable/i.test(String(error))) throw error;
              await found.el.click({ force: true });
              result.note = 'element keeps moving; clicked anyway';
            }
          } else if (step.type === 'type') {
            await found.el.fill(step.value_source.kind === 'static' ? step.value_source.value : TEST_VALUE);
          } else if (step.type === 'press') {
            await found.el.press(step.key!);
          } else if (step.type === 'hover') {
            await found.el.hover();
          } else {
            await found.el.scrollIntoViewIfNeeded();
          }
        }
      }
    } catch (error) {
      result.ok = false;
      result.note = String(error).split('\n')[0].slice(0, 160);
    }
    result.ms = Date.now() - started;
    results.push(result);
    if (!result.ok && step.on_fail === 'stop') break;
  }
  return results;
}

export const passed = (journey: JourneyVersion, results: StepResult[]) =>
  results.length === journey.steps.length && results.every((r) => r.ok);
