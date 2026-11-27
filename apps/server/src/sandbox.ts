// Remote sandbox (plan 5.4, "after launch" option): a Chromium on the server, streamed to the dashboard as JPEG frames,
// driven by the author's mouse and keys, with the recorder injected. The same Recording and replay as `npm run record`.
// shortcut: runs inside the API process with its secrets; move to its own service with no secrets before other people record (plan 5.4 remote sandbox requirements).
import { randomBytes } from 'node:crypto';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { Recording } from '@journey-agent/recorder/record';
import { passed, prepareReplay, replayJourney, type StepResult } from '@journey-agent/recorder/replay';
import type { JourneyVersion, Step } from '@journey-agent/step-format';
import { hostBlocked } from './netguard.ts';

export const VIEWPORT = { width: 1280, height: 800 };
const IDLE_MS = 10 * 60_000;
const MAX_LIFETIME_MS = 30 * 60_000;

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
  | { type: 'back' | 'reload' };

export interface SandboxOptions {
  agentId: string;
  allowedDomains: string[];
  journeyId: string;
  title: string;
  intents: string[];
  startUrl: string;
  previousVersion?: number;
  /** Tests and local dev only: lets the browser reach localhost (the demo site). Never in production. */
  allowLocal?: boolean;
}

export class Sandbox {
  readonly id = randomBytes(24).toString('base64url');
  readonly options: SandboxOptions;
  state: 'starting' | 'recording' | 'replaying' | 'review' | 'closed' = 'starting';
  draft?: JourneyVersion;
  replay?: { results: StepResult[]; passed: boolean };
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
    this.recording = new Recording({ journeyId: options.journeyId, title: options.title, intents: options.intents, startUrl: options.startUrl, previousVersion: options.previousVersion,
      // The page's own Finish button: same as Finish in the dashboard. An empty recording just keeps recording.
      onFinish: () => {
        if (this.state === 'recording') {
          try {
            this.finish();
          } catch {}
        }
      },
    });
  }

  async start() {
    // Containers often have a tiny /dev/shm, which crashes Chromium; use /tmp instead.
    this.browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
    this.context = await this.browser.newContext({ viewport: VIEWPORT, acceptDownloads: false, serviceWorkers: 'block' });
    await this.guardNetwork(this.context);
    await this.recording.attach(this.context);
    await prepareReplay(this.context);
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
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height });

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
      case 'back': return void (await page.goBack().catch(() => null));
      case 'reload': return void (await page.reload().catch(() => null));
    }
  }

  /** Stops recording and builds the draft (validated by parseJourney inside Recording.draft). */
  finish(): JourneyVersion {
    this.draft = this.recording.draft(); // throws for an empty recording, before anything changes
    this.recording.paused = true;
    this.replay = undefined;
    this.emitSteps();
    this.setState('review');
    return this.draft;
  }

  /** Plays the draft in the same browser, so the author watches it. Destructive steps are only found, never clicked. */
  async runReplay() {
    if (!this.draft || !this.page) throw new Error('Finish the recording first');
    this.touch();
    this.setState('replaying');
    try {
      const results = await replayJourney(this.page, this.draft, this.options.startUrl);
      this.replay = { results, passed: passed(this.draft, results) };
      return this.replay;
    } finally {
      this.setState('review');
    }
  }

  /** Back to recording after a review, keeping the steps so far. */
  resume() {
    this.recording.paused = false;
    this.draft = undefined;
    this.replay = undefined;
    this.setState('recording');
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
    return { type: 'steps', steps: this.draft?.steps ?? this.recording.steps, paused: this.recording.paused, not_unique: [...this.recording.notUnique] };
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
    case 'back':
    case 'reload':
      return { type: body.type };
    default:
      return null;
  }
}
