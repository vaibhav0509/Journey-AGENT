// Remote sandbox (plan 5.4, "after launch" option): a Chromium on the server, streamed to the dashboard as JPEG frames,
// driven by the author's mouse and keys, with the recorder injected. The same Recording and replay as `npm run record`.
// shortcut: runs inside the API process with its secrets; move to its own service with no secrets before other people record (plan 5.4 remote sandbox requirements).
import { randomBytes } from 'node:crypto';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { Recording } from '@journey-agent/recorder/record';
import { passed, prepareReplay, replayJourney, type StepResult } from '@journey-agent/recorder/replay';
import { createHash } from 'node:crypto';
import type { JourneyVersion, Step } from '@journey-agent/step-format';
import { hostBlocked } from './netguard.ts';
import type { Shot } from './store.ts';

export const VIEWPORT = { width: 1280, height: 800 };
const IDLE_MS = 10 * 60_000;
const MAX_LIFETIME_MS = 30 * 60_000;
// Every form field is blurred in step screenshots: they may hold account data.
const MASK = 'input:not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]), textarea, select, [contenteditable]:not([contenteditable=false])';

/** What a step points at; screenshots are filed under it, so text-only edits keep them. */
export const stepKey = (s: Step) => createHash('sha256').update(JSON.stringify([s.type, s.selector, s.url ?? ''])).digest('base64url').slice(0, 22);
/** Everything replay depends on. A save that changes it needs a passing replay of exactly these steps first (plan 5.4 step 4). */
export const replayKey = (j: JourneyVersion) =>
  JSON.stringify([j.start_url ?? '', j.steps.map((s) => [s.type, s.selector, s.fallback_selectors, s.url ?? '', s.key ?? '', s.value_source])]);

export type SandboxEvent =
  | { type: 'frame'; data: string }
  | { type: 'url'; url: string }
  | { type: 'steps'; steps: Step[]; paused: boolean; not_unique: string[] }
  | { type: 'state'; state: Sandbox['state']; reason?: string };


export type SandboxInput =
  | { type: 'move' | 'click'; x: number; y: number }
  | { type: 'wheel'; dx: number; dy: number }
  | { type: 'key'; key: string }
  | { type: 'text'; text: string }
  /** Several typed characters at once, still with key events (the dashboard batches fast typing into one request). */
  | { type: 'type'; text: string }
  | { type: 'back' | 'reload' };

export interface SandboxOptions {
  agentId: string;
  allowedDomains: string[];
  journeyId: string;
  startUrl: string;
  /** The built widget and the API it should call: added to every page, like the snippet, so authors see it before it's live. */
  widget?: { js: string; api: string };
  /** Tests and local dev only: lets the browser reach localhost (the demo site). Never in production. */
  allowLocal?: boolean;
}

export class Sandbox {
  readonly id = randomBytes(24).toString('base64url');
  readonly options: SandboxOptions;
  /** "recording" means the browser is live; whether clicks become steps is `recording.paused` (Browse vs Record). */
  state: 'starting' | 'recording' | 'replaying' | 'closed' = 'starting';
  /** The last replay that passed: its replayKey and the screenshots it took, by step key. */
  passed?: { key: string; shots: Record<string, Shot> };
  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;
  private recording: Recording;
  private listeners = new Set<(e: SandboxEvent) => void>();
  private lastFrame?: string;
  private lastSteps = '';
  private idleTimer?: NodeJS.Timeout;
  private lifeTimer?: NodeJS.Timeout;
  private pollTimer?: NodeJS.Timeout;
  private blockedHosts = new Map<string, Promise<boolean>>();

  constructor(options: SandboxOptions) {
    this.options = options;
    // Starts in Browse mode: the author clicks around first and presses Record when ready.
    this.recording = new Recording({ journeyId: options.journeyId, title: options.journeyId, startUrl: options.startUrl,
      onFinish: () => this.setMode(false), // the in-page Finish button: back to Browse
    });
    this.recording.paused = true;
  }

  async start() {
    // Containers often have a tiny /dev/shm, which crashes Chromium; use /tmp instead.
    // allowLocal (dev): Chrome otherwise stops a public site's widget from calling the API on localhost.
    const local = this.options.allowLocal ? ['--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests'] : [];
    this.browser = await chromium.launch({ args: ['--disable-dev-shm-usage', ...local] });
    this.context = await this.browser.newContext({ viewport: VIEWPORT, acceptDownloads: false, serviceWorkers: 'block' });
    await this.guardNetwork(this.context);
    await this.recording.attach(this.context);
    await prepareReplay(this.context);
    if (this.options.widget) await this.context.addInitScript({ content: widgetScript(this.options.widget, this.options.agentId) });
    const page = (this.page = await this.context.newPage());
    this.context.on('page', (p) => void (p !== page && p.close())); // pop-ups: one tab only (registered after the main tab exists)
    page.on('dialog', (d) => void d.dismiss().catch(() => {})); // alert() would freeze the stream
    page.on('framenavigated', (f) => f === page.mainFrame() && this.emit({ type: 'url', url: f.url() }));

    const cdp = await this.context.newCDPSession(page);
    cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
      this.lastFrame = data;
      this.emit({ type: 'frame', data });
      void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 55, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height });

    this.pollTimer = setInterval(() => this.emitSteps(), 300);
    this.lifeTimer = setTimeout(() => void this.close('The sandbox closes after 30 minutes.'), MAX_LIFETIME_MS);
    this.touch();
    this.setState('recording');
    await page.goto(this.options.startUrl).catch(() => {}); // a slow or failing first load still leaves a usable browser
  }

  /** Same-site pages only at the top level; nothing private anywhere (SSRF). */
  private async guardNetwork(context: BrowserContext) {
    const blocked = (host: string) => {
      if (this.options.allowLocal) return Promise.resolve(false);
      if (!this.blockedHosts.has(host)) this.blockedHosts.set(host, hostBlocked(host));
      return this.blockedHosts.get(host)!;
    };
    await context.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const topLevel = request.isNavigationRequest() && request.frame() === this.page?.mainFrame();
      if (topLevel && !this.options.allowedDomains.includes(url.hostname)) return route.abort('blockedbyclient');
      if (!/^https?:$/.test(url.protocol) || (await blocked(url.hostname))) return route.abort('blockedbyclient');
      return route.continue();
    });
    await context.routeWebSocket(/.*/, async (ws) => {
      const url = new URL(ws.url());
      if (await blocked(url.hostname)) return ws.close();
      ws.connectToServer();
    });
  }

  async input(event: SandboxInput) {
    const page = this.page;
    if (!page || this.state !== 'recording') return;
    this.touch();
    switch (event.type) {
      case 'move': return page.mouse.move(event.x, event.y);
      case 'click': return page.mouse.click(event.x, event.y);
      case 'wheel': return page.mouse.wheel(event.dx, event.dy);
      case 'key': return event.key.length === 1 ? page.keyboard.type(event.key) : page.keyboard.press(event.key);
      case 'text': return page.keyboard.insertText(event.text);
      case 'type': return page.keyboard.type(event.text);
      case 'back': return void (await page.goBack().catch(() => null));
      case 'reload': return void (await page.reload().catch(() => null));
    }
  }

  /** Record (clicks become steps) or Browse (they don't). */
  setMode(record: boolean) {
    this.recording.paused = !record;
    void this.page?.evaluate('window.__jaSync?.()').catch(() => {}); // the in-page bar keeps its own copy of the state
    this.emitSteps();
  }

  /**
   * Plays the author's draft in the same browser, so they watch it, and takes a masked screenshot of each step's element.
   * Destructive steps are only found, never clicked. The caller has validated the journey.
   */
  async runReplay(journey: JourneyVersion) {
    if (!this.page || this.state !== 'recording') throw new Error('The browser is busy');
    this.touch();
    const wasPaused = this.recording.paused;
    this.recording.paused = true; // replay clicks are not new steps
    this.recording.hideWidget = true; // the chat button must not cover steps or show in screenshots
    void this.page.evaluate('window.__jaSync?.()').catch(() => {});
    this.setState('replaying');
    const shots: Record<string, Shot> = {};
    try {
      const page = this.page;
      const results = await replayJourney(page, journey, this.options.startUrl, async (step, el) => {
        await el.scrollIntoViewIfNeeded();
        const box = await el.boundingBox();
        const image = await page.screenshot({ type: 'jpeg', quality: 55, mask: [page.locator(MASK)], maskColor: '#8a93a6', animations: 'disabled', style: 'journey-recorder-root,journey-agent-root{display:none!important}' }); // without the recording bar or the widget
        shots[stepKey(step)] = { image: image.toString('base64'), box };
      });
      const ok = passed(journey, results);
      this.passed = ok ? { key: replayKey(journey), shots } : undefined;
      return { results, passed: ok, shots: Object.fromEntries(journey.steps.map((s) => [s.id, shots[stepKey(s)]]).filter(([, v]) => v)) };
    } finally {
      this.recording.paused = wasPaused;
      this.recording.hideWidget = false;
      void this.page?.evaluate('window.__jaSync?.()').catch(() => {});
      if ((this.state as Sandbox['state']) === 'replaying') this.setState('recording'); // not if it closed meanwhile
      this.emitSteps();
    }
  }

  subscribe(listener: (e: SandboxEvent) => void) {
    this.listeners.add(listener);
    listener({ type: 'state', state: this.state });
    if (this.page) listener({ type: 'url', url: this.page.url() });
    if (this.lastFrame) listener({ type: 'frame', data: this.lastFrame });
    listener(this.stepsEvent());
    return () => this.listeners.delete(listener);
  }

  async close(reason = 'Closed.') {
    if (this.state === 'closed') return;
    this.setState('closed', reason);
    clearTimeout(this.idleTimer);
    clearTimeout(this.lifeTimer);
    clearInterval(this.pollTimer);
    this.listeners.clear();
    await this.browser?.close().catch(() => {});
  }

  private touch() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => void this.close('The sandbox closed after 10 minutes without input.'), IDLE_MS);
  }

  private stepsEvent(): SandboxEvent {
    return { type: 'steps', steps: this.recording.steps, paused: this.recording.paused, not_unique: [...this.recording.notUnique] };
  }

  private emitSteps() {
    const event = this.stepsEvent();
    const key = JSON.stringify(event);
    if (key !== this.lastSteps) (this.lastSteps = key), this.emit(event);
  }

  private setState(state: Sandbox['state'], reason?: string) {
    this.state = state;
    this.emit({ type: 'state', state, reason });
  }

  private emit(event: SandboxEvent) {
    for (const listener of this.listeners) listener(event);
  }
}

/** The widget as the snippet would load it, top window only, skipped when the site already has its own tag. */
export function widgetScript(widget: { js: string; api: string }, agentId: string) {
  return `(() => {
  if (window.top !== window || !/^https?:$/.test(location.protocol)) return;
  window.JourneyAgentConfig = { api: ${JSON.stringify(widget.api)}, agent: ${JSON.stringify(agentId)} };
  const run = () => { if (!document.querySelector('script[data-agent][src*="widget"]')) { ${widget.js}
 } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
})();`;
}

/** Checks untrusted input from the dashboard; returns null when it isn't a valid event. */
export function parseInput(body: Record<string, unknown>): SandboxInput | null {
  const num = (v: unknown, max: number) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max;
  switch (body.type) {
    case 'move':
    case 'click':
      return num(body.x, VIEWPORT.width) && num(body.y, VIEWPORT.height) && (body.x as number) >= 0 && (body.y as number) >= 0
        ? { type: body.type, x: body.x as number, y: body.y as number }
        : null;
    case 'wheel':
      return num(body.dx, 5000) && num(body.dy, 5000) ? { type: 'wheel', dx: body.dx as number, dy: body.dy as number } : null;
    case 'key':
      return typeof body.key === 'string' && /^[^\s]{1,24}$|^ $/.test(body.key) ? { type: 'key', key: body.key } : null;
    case 'text':
      return typeof body.text === 'string' && body.text.length > 0 && body.text.length <= 2000 ? { type: 'text', text: body.text } : null;
    case 'type':
      return typeof body.text === 'string' && body.text.length > 0 && body.text.length <= 64 && !/[\r\n\t]/.test(body.text) ? { type: 'type', text: body.text } : null;
    case 'back':
    case 'reload':
      return { type: body.type };
    default:
      return null;
  }
}
