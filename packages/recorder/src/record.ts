// A recording session in a Playwright browser context (plan 5.4, local sandbox).
// The in-page script (page.ts, bundled to dist/recorder.js) captures steps; this side keeps them and builds the draft.
import { readFile } from 'node:fs/promises';
import type { BrowserContext } from '@playwright/test';
import { parseJourney, type JourneyVersion, type Step } from '@journey-agent/step-format';
import type { CapturedStep } from './page.ts';

export interface RecordingOptions {
  journeyId: string;
  title: string;
  intents?: string[];
  startUrl: string;
  /** Previous published version, so the draft gets the next number. */
  previousVersion?: number;
  /** Called on every Finish click in the page (the remote sandbox finishes from there too). */
  onFinish?: () => void;
}

export class Recording {
  readonly steps: Step[] = [];
  paused = false;
  /** Hides the site's chat widget even while paused (the remote sandbox sets it during a replay). */
  hideWidget = false;
  locale = 'en';
  /** Steps whose selector matched more than one element when recorded. */
  readonly notUnique = new Set<string>();
  readonly finished: Promise<void>;
  private finish!: () => void;
  private readonly options: RecordingOptions;

  constructor(options: RecordingOptions) {
    this.options = options;
    this.finished = new Promise((resolve) => (this.finish = resolve));
  }

  /** Must run before the first page opens in the context. */
  async attach(context: BrowserContext) {
    // The widget is hidden while recording, so clicks on the chat never become steps.
    const state = () => ({ count: this.steps.length, paused: this.paused, hideWidget: this.hideWidget || !this.paused });
    await context.exposeBinding('__jaState', state);
    await context.exposeBinding('__jaPause', () => ((this.paused = !this.paused), state()));
    await context.exposeBinding('__jaUndo', () => (this.steps.pop(), state()));
    await context.exposeBinding('__jaFinish', () => (this.finish(), this.options.onFinish?.()));
    await context.exposeBinding('__jaRecord', (_source, captured: CapturedStep) => {
      if (!this.paused) this.add(captured);
      return state();
    });
    const script = await readFile(new URL('../dist/recorder.js', import.meta.url), 'utf8');
    await context.addInitScript({ content: script });
  }

  private add({ locale, unique, ...captured }: CapturedStep) {
    if (!this.steps.length) this.locale = locale;
    const step: Step = { id: `step-${this.steps.length + 1}`, on_fail: 'stop', timeout_ms: 8000, ...captured };
    if (!unique) this.notUnique.add(step.id);
    this.steps.push(step);
  }

  /** The draft journey; validated with the same parser the server and widget use. */
  draft(): JourneyVersion {
    const steps = this.steps.map((s, i) => ({ ...s, id: `step-${i + 1}` }));
    return parseJourney({
      journey_id: this.options.journeyId,
      version: (this.options.previousVersion ?? 0) + 1,
      title: this.options.title,
      description: '',
      intents: this.options.intents ?? [],
      locale: this.locale,
      start_url: this.options.startUrl,
      steps,
    });
  }
}
