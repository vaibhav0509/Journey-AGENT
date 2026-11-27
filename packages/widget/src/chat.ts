// Chat panel: talks to the public API (plan 5.2) and turns offers into walkthroughs only on the visitor's click.
import { button, h, type Ui } from './ui.ts';

export interface ChatOptions {
  api: string;
  agent: string;
  title: string;
  /** Called when the visitor clicks "Show me" on an offer. */
  onAccept(journeyId: string): void;
}

type ServerEvent =
  | { type: 'text'; text: string }
  | { type: 'offer'; journey_id: string; title: string; steps: number }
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
  // shortcut: the session lives in memory, so a page load starts a new chat; keep it in sessionStorage if visitors need continuity
  private token: string | null = null;
  private busy = false;

  constructor(ui: Ui, options: ChatOptions) {
    this.options = options;
    this.input = document.createElement('input'); // h() props make tsc's union for <input> too complex
    Object.assign(this.input, { type: 'text', placeholder: 'Ask a question', maxLength: 1000 });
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
      h('header', {}, h('span', { textContent: options.title }), button('Close', () => this.toggle(false))),
      this.log,
      form,
    );
    this.panel.setAttribute('aria-label', options.title);
    this.launcher = h('button', { type: 'button', className: 'launcher', textContent: '?', onclick: () => this.toggle() });
    this.launcher.setAttribute('aria-label', `Open ${options.title}`);
    ui.dock.append(this.panel, this.launcher);
  }

  toggle(open = this.panel.hidden) {
    this.panel.hidden = !open;
    this.launcher.setAttribute('aria-expanded', String(open));
    if (open) this.input.focus();
  }

  private bubble(role: 'user' | 'bot', text: string) {
    const el = h('div', { className: `msg ${role}`, textContent: text });
    this.log.append(el);
    this.log.scrollTop = this.log.scrollHeight;
    return el;
  }

  private async send() {
    const text = this.input.value.trim();
    if (!text || this.busy) return;
    this.busy = this.sendButton.disabled = true; // one reply at a time, and the visitor can see it
    this.input.value = '';
    this.bubble('user', text);
    const reply = this.bubble('bot', '…');
    try {
      let res = await this.post(text);
      if (res.status === 401) {
        this.token = null; // session expired: start a new one once
        res = await this.post(text);
      }
      if (!res.ok || !res.body) {
        const error = await res.json().catch(() => null);
        reply.textContent = (error as { error?: string } | null)?.error ?? FAILED_TEXT;
        return;
      }
      reply.textContent = '';
      for await (const event of serverEvents(res.body)) {
        if (event.type === 'text') reply.textContent += event.text;
        else if (event.type === 'error') reply.textContent = event.message;
        else if (event.type === 'offer') this.offer(event);
        this.log.scrollTop = this.log.scrollHeight;
      }
    } catch {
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
      this.token = ((await res.json()) as { session_token: string }).session_token;
    }
    return fetch(`${this.options.api}/v1/chat/message`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.token}` },
      body: JSON.stringify({ text }),
    });
  }

  /** The offer only shows a card; nothing moves until "Show me" (plan 5.3 Consent). */
  private offer(event: Extract<ServerEvent, { type: 'offer' }>) {
    const card = h('div', { className: 'offer' },
      h('p', { className: 'title', textContent: event.title }),
      h('p', { className: 'meta', textContent: `${event.steps} steps · you stay in control` }),
    );
    const done = (label: string) => card.replaceChildren(h('p', { className: 'meta', textContent: label }));
    card.append(h('div', { className: 'row' },
      button('Show me', () => {
        done(`Started: ${event.title}`);
        this.toggle(false);
        this.options.onAccept(event.journey_id);
      }, true),
      button('No thanks', () => done('Offer declined')),
    ));
    this.log.append(card);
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
