// Chat panel: talks to the public API (plan 5.2) and turns offers into walkthroughs only on the visitor's click.
import { button, h, type Ui } from './ui.ts';

export interface ChatOptions {
  api: string;
  agent: string;
  title: string;
  /** Called when the visitor clicks "Show me" or "Do it for me" on an offer. */
  onAccept(journeyId: string, mode: 'guide' | 'drive'): void;
  look?: Look;
  conversation?: Conversation;
  /** Which offer button is the main one; both always need a click (plan 5.3 Consent). */
  defaultMode?: 'guide' | 'drive';
  /** Title and length of a walkthrough, for checklist offers. */
  describe?(journeyId: string): Promise<{ title: string; steps: number }>;
}

/** apps/server/src/agents.ts Conversation, as /config sends it. */
export interface Conversation {
  starters: string[];
  suggestions: string[];
  pages: { path: string; starters: string[]; suggestions: string[] }[];
  checklist: { title: string; items: { label: string; journey_id: string }[] };
}

/** The text parts of the agent's appearance settings (apps/server/src/agents.ts Appearance). */
export interface Look {
  launcher: 'icon' | 'pill' | 'typing' | 'bot' | 'orb' | 'flame' | 'storm' | 'nebula';
  launcher_motion: 'none' | 'float' | 'pulse' | 'wiggle';
  launcher_label: string;
  greeting: string;
  placeholder: string;
  footer: string;
  title: string;
  subtitle: string;
  waiting: string[];
}

const GREETED_KEY = 'journey-agent-greeted';
const DONE_KEY = 'journey-agent:done:';
const TOKEN_KEY = 'journey-agent:chat:';

/** Starters and suggestions for this page: the first matching page entry, else the defaults. */
export function forPage(c: Conversation, path: string) {
  return c.pages.find((p) => hiddenOn([p.path], path)) ?? c;
}

/** "/billing" hides that page only; "/billing/*" hides it and everything under it. */
export function hiddenOn(pages: string[], path: string) {
  return pages.some((p) => (p.endsWith('/*') ? path === p.slice(0, -2) || path.startsWith(p.slice(0, -1)) : path === p));
}

/** "Sources:" under a reply: the knowledge it cited. Web pages are links (only http(s), opened in a new tab); text and files are names. */
function sourceList(sources: { title: string; url: string | null }[]) {
  const items = sources.map((s) =>
    s.url && /^https?:\/\//.test(s.url) ? h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer', textContent: s.title }) : h('span', { textContent: s.title }));
  return h('div', { className: 'sources' }, 'Sources: ', ...items.flatMap((el, i) => (i ? [', ', el] : [el])));
}

type ServerEvent =
  | { type: 'text'; text: string }
  | { type: 'offer'; journey_id: string; title: string; steps: number }
  | { type: 'sources'; sources: { title: string; url: string | null }[] }
  | { type: 'error'; message: string }
  | { type: 'done' };

const FAILED_TEXT = "Sorry, I can't reach the assistant right now. Please try again.";

export class Chat {
  private readonly options: ChatOptions;
  private readonly panel: HTMLElement;
  private readonly log: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly launcher: HTMLButtonElement;
  private readonly sendButton: HTMLButtonElement;
  // The token survives page loads in this tab, so walkthrough progress on the next page still reaches the same chat.
  // shortcut: the messages themselves are not restored after a page load; the panel starts empty
  private token: string | null = null;
  private busy = false;
  private started = false;
  private suggestionRow: HTMLElement | null = null;
  private greeting: HTMLElement | null = null;

  constructor(ui: Ui, options: ChatOptions) {
    this.options = options;
    this.token = stored(TOKEN_KEY + options.agent);
    this.input = document.createElement('input'); // h() props make tsc's union for <input> too complex
    const look = options.look;
    Object.assign(this.input, { type: 'text', placeholder: look?.placeholder || 'Ask a question', maxLength: 1000 });
    this.input.setAttribute('aria-label', 'Ask a question');
    this.log = h('div', { className: 'log' });
    this.log.setAttribute('role', 'log');
    this.log.setAttribute('aria-live', 'polite');
    this.sendButton = h('button', { type: 'submit', className: 'primary', textContent: 'Send' });
    const form = h('form', {}, this.input, this.sendButton);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.send();
    });
    this.panel = h('section', { className: 'panel', hidden: true },
      h('header', {},
        h('div', {}, h('span', { textContent: look?.title || options.title }), ...(look?.subtitle ? [h('p', { className: 'sub', textContent: look.subtitle })] : [])),
        button('Close', () => this.toggle(false))),
      this.log,
      form,
    );
    if (look?.footer) this.panel.append(h('p', { className: 'foot', textContent: look.footer }));
    this.panel.setAttribute('aria-label', options.title);
    const kind = look?.launcher ?? 'icon';
    const orb = ['orb', 'flame', 'storm', 'nebula'].includes(kind);
    this.launcher = h('button', { type: 'button', className: `launcher ${orb && kind !== 'orb' ? `orb ${kind}` : kind} m-${look?.launcher_motion ?? 'none'}`, onclick: () => this.toggle() });
    // Drawn with CSS (ui.ts): orbs get two swirls and a core, the robot two eyes, the bubbles three dots.
    if (kind === 'pill') this.launcher.textContent = look!.launcher_label;
    else if (orb) this.launcher.append(h('i'), h('i'), h('i'));
    else if (kind === 'bot') this.launcher.append(h('b', { className: 'face' }, h('i'), h('i')));
    else this.launcher.append(h('b', { className: 'glyph' }, h('i'), h('i'), h('i')));
    this.launcher.setAttribute('aria-label', `Open ${options.title}`);
    ui.dock.append(this.panel, this.launcher);
    if (look?.greeting && !seen()) this.greet(ui, look.greeting);
  }

  /** The greeting bubble next to the button, once per visit; a click opens the chat. */
  private greet(ui: Ui, text: string) {
    const close = button('×', () => (bubble.remove(), markSeen()));
    close.setAttribute('aria-label', 'Dismiss');
    const bubble = h('div', { className: 'greet', onclick: (e: Event) => e.target !== close && this.toggle(true) }, h('p', { textContent: text }), close);
    this.greeting = bubble;
    ui.dock.append(bubble);
  }

  /** Preview in the dashboard's Design tab: a sample conversation, no network. */
  demo(name: string) {
    const c = this.options.conversation;
    if (!c?.starters.length && !c?.checklist.items.length) this.bubble('bot', `Hi! I'm ${name}. Ask me anything about this site.`);
    const greeting = this.greeting;
    this.greeting = null; // the preview shows the greeting and the open chat together
    this.toggle(true);
    this.greeting = greeting;
    if (c?.suggestions.length || c?.checklist.items.length) return; // the author's opening is the preview
    this.bubble('user', 'How do I get in touch?');
    this.bubble('bot', 'I can show you where the contact form is.');
    this.offer({ type: 'offer', journey_id: 'preview', title: 'Contact us', steps: 3 });
    if (this.options.look?.waiting.length) this.waiting(this.bubble('bot', '')); // shows the waiting phrases
  }

  toggle(open = this.panel.hidden) {
    this.panel.hidden = !open;
    this.launcher.setAttribute('aria-expanded', String(open));
    if (open && this.greeting) (this.greeting.remove(), (this.greeting = null), markSeen()); // it sits where the chat opens
    if (open && !this.started) this.start();
    if (open) this.input.focus();
  }

  /** First open: checklist, the author's opening messages and suggested questions. */
  private start() {
    this.started = true;
    const c = this.options.conversation;
    if (!c) return;
    if (c.checklist.items.length) this.checklist(c.checklist);
    const page = forPage(c, location.pathname);
    for (const text of page.starters) this.bubble('bot', text);
    if (page.suggestions.length) {
      this.suggestionRow = h('div', { className: 'chips' }, ...page.suggestions.map((t) => h('button', { type: 'button', className: 'chip', textContent: t, onclick: () => void this.send(t) })));
      this.log.append(this.suggestionRow);
    }
  }

  /** "0 of 3" list; ticks come from walkthroughs finished in this browser (no visitor data leaves it). */
  private checklist(list: Conversation['checklist']) {
    const done = doneSet(this.options.agent);
    const count = list.items.filter((i) => done.has(i.journey_id)).length;
    const box = h('section', { className: 'checklist' },
      h('p', { className: 'title', textContent: list.title || 'Get started' }),
      h('p', { className: 'meta', textContent: `${count} of ${list.items.length} done` }),
      h('ol', {}, ...list.items.map((item) => {
        const tick = done.has(item.journey_id);
        const b = h('button', { type: 'button', className: tick ? 'item done' : 'item', textContent: `${tick ? '✓ ' : ''}${item.label}`, onclick: () => void this.pick(item.journey_id) });
        return h('li', {}, b);
      })),
    );
    box.setAttribute('aria-label', list.title || 'Get started');
    this.log.append(box);
  }

  private async pick(journeyId: string) {
    const info = await this.options.describe?.(journeyId).catch(() => null);
    if (!info) return void this.bubble('bot', FAILED_TEXT);
    this.offer({ type: 'offer', journey_id: journeyId, ...info });
    this.log.scrollTop = this.log.scrollHeight;
  }

  private bubble(role: 'user' | 'bot', text: string) {
    const el = h('div', { className: `msg ${role}`, textContent: text });
    this.log.append(el);
    this.log.scrollTop = this.log.scrollHeight;
    return el;
  }

  /** Animated dots, and the author's waiting phrases in turn, until the reply starts. Returns the function that clears them. */
  private waiting(reply: HTMLElement) {
    const phrases = this.options.look?.waiting ?? [];
    const phrase = h('span', { textContent: phrases[0] ?? '' });
    reply.replaceChildren(h('span', { className: 'dots', ariaLabel: 'Replying' }, h('i'), h('i'), h('i')), phrase);
    let i = 0;
    const timer = phrases.length > 1 ? setInterval(() => (phrase.textContent = phrases[++i % phrases.length]), 2000) : 0;
    let on = true;
    return () => {
      if (!on) return;
      on = false;
      clearInterval(timer);
      reply.replaceChildren();
    };
  }

  private async send(typed?: string) {
    const text = (typed ?? this.input.value).trim();
    if (!text || this.busy) return;
    this.busy = this.sendButton.disabled = true; // one reply at a time, and the visitor can see it
    if (typed === undefined) this.input.value = '';
    this.suggestionRow?.remove();
    this.suggestionRow = null;
    this.bubble('user', text);
    const reply = this.bubble('bot', '');
    const stopWaiting = this.waiting(reply);
    try {
      let res = await this.post(text);
      if (res.status === 401) {
        this.setToken(null); // session expired: start a new one once
        res = await this.post(text);
      }
      if (!res.ok || !res.body) {
        stopWaiting();
        const error = await res.json().catch(() => null);
        reply.textContent = (error as { error?: string } | null)?.error ?? FAILED_TEXT;
        return;
      }
      for await (const event of serverEvents(res.body)) {
        stopWaiting();
        if (event.type === 'text') reply.textContent += event.text;
        else if (event.type === 'error') reply.textContent = event.message;
        else if (event.type === 'offer') this.offer(event);
        else if (event.type === 'sources') this.log.append(sourceList(event.sources));
        this.log.scrollTop = this.log.scrollHeight;
      }
    } catch {
      stopWaiting();
      reply.textContent = FAILED_TEXT;
    } finally {
      this.busy = this.sendButton.disabled = false;
    }
  }

  private async post(text: string): Promise<Response> {
    if (!this.token) {
      const res = await fetch(`${this.options.api}/v1/chat/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agent_id: this.options.agent }),
      });
      if (!res.ok) return res;
      this.setToken(((await res.json()) as { session_token: string }).session_token);
    }
    return fetch(`${this.options.api}/v1/chat/message`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.token}` },
      body: JSON.stringify({ text, path: location.pathname }),
    });
  }

  private setToken(token: string | null) {
    this.token = token;
    try {
      if (token) sessionStorage.setItem(TOKEN_KEY + this.options.agent, token);
      else sessionStorage.removeItem(TOKEN_KEY + this.options.agent);
    } catch {
      // storage blocked: the chat works, progress after a page load just isn't linked to it
    }
  }

  /** The offer only shows a card; nothing moves until "Show me" (plan 5.3 Consent). */
  private offer(event: Extract<ServerEvent, { type: 'offer' }>) {
    const card = h('div', { className: 'offer' },
      h('p', { className: 'title', textContent: event.title }),
      h('p', { className: 'meta', textContent: `${event.steps} steps · you stay in control` }),
    );
    const done = (label: string) => card.replaceChildren(h('p', { className: 'meta', textContent: label }));
    const accept = (mode: 'guide' | 'drive') => () => {
      done(`Started: ${event.title}`);
      this.toggle(false);
      this.options.onAccept(event.journey_id, mode);
    };
    const drive = this.options.defaultMode === 'drive';
    // The default mode only decides which button leads; nothing starts without the visitor's click.
    const buttons = drive
      ? [button('Do it for me', accept('drive'), true), button('Show me', accept('guide'))]
      : [button('Show me', accept('guide'), true)];
    card.append(h('div', { className: 'row' }, ...buttons, button('No thanks', () => done('Offer declined'))));
    this.log.append(card);
  }
}

/** Walkthroughs finished in this browser, for the checklist. localStorage can throw; then nothing is ticked. */
function doneSet(agent: string): Set<string> {
  try {
    const ids = JSON.parse(localStorage.getItem(DONE_KEY + agent) ?? '[]');
    return new Set(Array.isArray(ids) ? ids.filter((i) => typeof i === 'string') : []);
  } catch {
    return new Set();
  }
}
export function markDone(agent: string, journeyId: string) {
  try {
    const ids = doneSet(agent).add(journeyId);
    localStorage.setItem(DONE_KEY + agent, JSON.stringify([...ids].slice(-50)));
  } catch {
    // ignore
  }
}

/**
 * Walkthrough progress for the agent owner's Monitor tab, on the chat this tab started (also on pages without the chat).
 * Nothing is sent when the visitor never chatted; failures are ignored.
 */
export function track(api: string, agent: string, journeyId: string, status: string, step: number) {
  const token = stored(TOKEN_KEY + agent);
  if (!token) return;
  fetch(`${api}/v1/chat/event`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ journey_id: journeyId, status, step }),
    keepalive: true, // a step that navigates must not cancel its own report
  }).catch(() => {});
}

function stored(key: string) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

// sessionStorage can throw (privacy settings); then the greeting just shows again.
function seen() {
  try {
    return sessionStorage.getItem(GREETED_KEY) === '1';
  } catch {
    return false;
  }
}
function markSeen() {
  try {
    sessionStorage.setItem(GREETED_KEY, '1');
  } catch {
    // ignore
  }
}

/** Parses the API's server-sent events. */
async function* serverEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ServerEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) if (line.startsWith('data: ')) yield JSON.parse(line.slice(6));
  }
}
