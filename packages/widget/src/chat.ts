// Chat panel: talks to the public API (plan 5.2) and turns offers into walkthroughs only on the visitor's click.
import { button, h, icon, type Ui } from './ui.ts';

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
  describe?(journeyId: string): Promise<{ title: string; steps: number; description?: string }>;
  /** The server turns speech into text and replies into audio (/v1/voice/*), so any browser can talk; otherwise the browser's own speech is used. */
  serverVoice?: boolean;
}

/** apps/server/src/agents.ts Conversation, as /config sends it. */
export interface Conversation {
  starters: string[];
  suggestions: string[];
  pages: { path: string; starters: string[]; suggestions: string[] }[];
  checklist: { title: string; items: { label: string; journey_id: string }[] };
  voice?: boolean;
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
const SPEAK_KEY = 'journey-agent:speak';
const MIC = 'M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11z';
const SPEAKER = 'M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05A4.47 4.47 0 0 0 16.5 12zM14 3.23v2.06a7 7 0 0 1 0 13.42v2.06A9 9 0 0 0 14 3.23z';

/** The browser's speech recognition (Chrome, Edge, Safari; not Firefox). Only what the widget uses. */
interface Recognizer {
  lang: string;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}
type RecognizerClass = new () => Recognizer;
const lang = () => document.documentElement.lang || navigator.language;
const MAX_RECORD_MS = 20_000; // matches what the server accepts (about a minute of audio is its limit, 20 seconds is plenty for a question)
const MAX_SPOKEN_CHARS = 800; // the server's limit for one spoken reply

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
  private previewing = false; // the dashboard's preview: no walkthroughs to start
  private suggestionRow: HTMLElement | null = null;
  private greeting: HTMLElement | null = null;
  private speaker: HTMLButtonElement | null = null;
  private mic: HTMLButtonElement | null = null;
  private recognizer: Recognizer | null = null;
  private recorder: MediaRecorder | null = null;
  private audio: HTMLAudioElement | null = null;
  private speakGen = 0; // a spoken reply that arrives after the visitor moved on is dropped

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
    // Voice uses only the browser's own speech; each part shows only where the browser has it.
    const voice = options.conversation?.voice === true;
    const w = window as unknown as { SpeechRecognition?: RecognizerClass; webkitSpeechRecognition?: RecognizerClass };
    const Recognition = voice ? (w.SpeechRecognition ?? w.webkitSpeechRecognition) : undefined;
    // The server voice records with the browser's microphone and works in any browser that can record; else the browser's recognition.
    const serverMic = voice && options.serverVoice === true && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
    if (serverMic || Recognition) {
      this.mic = h('button', { type: 'button', className: 'voice mic', onclick: () => (serverMic ? void this.record() : this.listen(Recognition!)) }, icon(MIC));
      this.mic.setAttribute('aria-label', 'Speak your question');
      this.mic.setAttribute('aria-pressed', 'false');
      form.insertBefore(this.mic, this.sendButton);
    }
    if (voice && ('speechSynthesis' in window || options.serverVoice === true)) {
      this.speaker = h('button', { type: 'button', className: 'voice', onclick: () => this.setSpeak(this.speaker!.getAttribute('aria-pressed') !== 'true') }, icon(SPEAKER));
      this.speaker.setAttribute('aria-label', 'Read replies aloud');
      this.setSpeak(stored(SPEAK_KEY) === '1');
    }
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.send();
    });
    this.panel = h('section', { className: 'panel', hidden: true },
      h('header', {},
        h('div', {}, h('span', { textContent: look?.title || options.title }), ...(look?.subtitle ? [h('p', { className: 'sub', textContent: look.subtitle })] : [])),
        h('div', { className: 'tools' }, ...(this.speaker ? [this.speaker] : []), button('Close', () => this.toggle(false)))),
      this.log,
      form,
    );
    if (look?.footer) this.panel.append(h('p', { className: 'foot', textContent: look.footer }));
    // Author's mark: invisible until selected, so a copy of the widget can be recognised.
    const mark = h('span', { className: 'mark', textContent: 'made by vaibhav0509' });
    mark.setAttribute('aria-hidden', 'true');
    this.panel.append(mark);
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
    this.previewing = true;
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
    else (this.recognizer?.stop(), this.recorder?.stop(), this.speaker && this.silence());
  }

  /** Off by default: reading aloud starts only when the visitor turns it on or asks by voice. Remembered for this tab. */
  private setSpeak(on: boolean) {
    if (!this.speaker) return;
    this.speaker.setAttribute('aria-pressed', String(on));
    if (!on) this.silence();
    try {
      sessionStorage.setItem(SPEAK_KEY, on ? '1' : '0');
    } catch {
      // storage blocked: it just starts off again on the next page
    }
  }

  /** Mic: the words fill the input as they are heard and are sent when the visitor stops; a second click stops early. */
  private listen(Recognition: RecognizerClass) {
    if (this.recognizer) return this.recognizer.stop();
    if (this.busy) return;
    if (this.speaker) this.silence(); // don't transcribe our own reply
    const r = new Recognition();
    let heard = '';
    r.lang = lang();
    r.interimResults = true;
    r.onresult = (e) => {
      const result = e.results[e.results.length - 1];
      this.input.value = result[0].transcript;
      if (result.isFinal) heard = result[0].transcript;
    };
    r.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') this.bubble('bot', 'The microphone is blocked. Allow it for this site in your browser, or type your question.');
    };
    r.onend = () => {
      this.recognizer = null;
      this.mic!.setAttribute('aria-pressed', 'false');
      if (!heard.trim()) return;
      this.setSpeak(true); // a spoken question gets a spoken answer
      void this.send();
    };
    this.recognizer = r;
    this.mic!.setAttribute('aria-pressed', 'true');
    r.start();
  }

  /** A walkthrough step's narration, read only while the visitor has voice on; `null` cuts it off. */
  narrate(text: string | null) {
    if (text === null) return void (this.speaker && this.silence());
    this.say(text);
  }

  /** Stops any voice that is speaking or about to (a reply still on its way is dropped when it arrives). */
  private silence() {
    this.speakGen++;
    this.audio?.pause();
    this.audio = null;
    if ('speechSynthesis' in window) speechSynthesis.cancel();
  }

  /** Reads a reply aloud when the visitor has that on: the server's voice, or the browser's if that isn't available or fails. Citation marks like [1] are left out. */
  private say(text: string) {
    const words = text.replace(/\s*\[\d+\]/g, '').trim();
    if (this.speaker?.getAttribute('aria-pressed') !== 'true' || !words) return;
    this.silence();
    const gen = this.speakGen;
    const browserVoice = () => {
      if (gen !== this.speakGen || !('speechSynthesis' in window)) return;
      const utterance = new SpeechSynthesisUtterance(words);
      utterance.lang = lang();
      speechSynthesis.speak(utterance);
    };
    if (!this.options.serverVoice) return browserVoice();
    void this.playServerVoice(words.slice(0, MAX_SPOKEN_CHARS), gen).catch(browserVoice);
  }

  private async playServerVoice(words: string, gen: number) {
    const res = await this.voiceCall('/v1/voice/speak', 'application/json', JSON.stringify({ text: words }));
    if (!res.ok) throw new Error(`voice: HTTP ${res.status}`);
    const blob = await res.blob();
    if (gen !== this.speakGen) return;
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    audio.onended = audio.onerror = () => URL.revokeObjectURL(url);
    this.audio = audio;
    await audio.play(); // refused without a recent click on some browsers: the caller falls back to the browser's voice
  }

  /** A voice request in this chat's session (started first if there is none; once more if it expired). */
  private async voiceCall(path: string, contentType: string, body: BodyInit): Promise<Response> {
    let res: Response | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!this.token) {
        const started = await this.startSession();
        if (!started.ok) return started;
      }
      res = await fetch(`${this.options.api}${path}`, { method: 'POST', headers: { 'content-type': contentType, authorization: `Bearer ${this.token}` }, body });
      if (res.status !== 401) break;
      this.setToken(null);
    }
    return res!;
  }

  /** Mic, server voice: records on the visitor's click (a second click, or a pause in their speech, ends it), the server turns it into text, and it is sent like a typed question. */
  private async record() {
    if (this.recorder) return this.recorder.stop();
    if (this.busy) return;
    this.silence(); // don't record our own reply
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      return void this.bubble('bot', 'The microphone is blocked. Allow it for this site in your browser, or type your question.');
    }
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported?.(t));
    const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const parts: Blob[] = [];
    recorder.ondataavailable = (e) => void (e.data.size && parts.push(e.data));
    const stopWatching = this.watchSilence(stream, () => recorder.state !== 'inactive' && recorder.stop());
    const limit = setTimeout(() => recorder.state !== 'inactive' && recorder.stop(), MAX_RECORD_MS);
    recorder.onstop = () => {
      clearTimeout(limit);
      stopWatching();
      stream.getTracks().forEach((t) => t.stop()); // the browser's "recording" mark goes away
      this.recorder = null;
      this.mic!.setAttribute('aria-pressed', 'false');
      if (parts.length) void this.transcribe(new Blob(parts, { type: recorder.mimeType || type || 'audio/webm' }));
    };
    this.recorder = recorder;
    this.mic!.setAttribute('aria-pressed', 'true');
    recorder.start();
  }

  /**
   * Calls `stop` a moment after the visitor stops talking (or if they never start).
   * shortcut: a fixed loudness threshold; a noisy room never counts as quiet, so the second click or the 20 s limit ends it.
   */
  private watchSilence(stream: MediaStream, stop: () => void): () => void {
    try {
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      const began = Date.now();
      let lastLoud = 0;
      const timer = setInterval(() => {
        analyser.getByteTimeDomainData(samples);
        const now = Date.now();
        if (samples.some((v) => Math.abs(v - 128) > 8)) lastLoud = now;
        if (lastLoud ? now - lastLoud > 1200 : now - began > 6000) stop();
      }, 100);
      return () => (clearInterval(timer), void ctx.close().catch(() => {}));
    } catch {
      return () => {}; // no audio analysis here: the second click or the time limit ends the recording
    }
  }

  private async transcribe(audio: Blob) {
    let text = '';
    try {
      const res = await this.voiceCall('/v1/voice/transcribe', audio.type, audio);
      if (!res.ok) throw new Error(`voice: HTTP ${res.status}`);
      text = (((await res.json()) as { text?: string }).text ?? '').trim();
    } catch {
      return void this.bubble('bot', "I couldn't use the microphone just now. Please type your question.");
    }
    if (!text) return void this.bubble('bot', "I didn't catch that. Try again, or type your question.");
    this.input.value = text.slice(0, this.input.maxLength);
    this.setSpeak(true); // a spoken question gets a spoken answer
    void this.send();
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

  /**
   * One card per walkthrough, with a progress bar ("1 of 3 done"). A card only shows the offer, so starting is still a
   * second click (plan 5.3 Consent). Ticks come from walkthroughs finished in this browser (no visitor data leaves it).
   */
  private checklist(list: Conversation['checklist']) {
    const done = doneSet(this.options.agent);
    const count = list.items.filter((i) => done.has(i.journey_id)).length;
    const cards = list.items.map((item) => {
      const tick = done.has(item.journey_id);
      const desc = h('span', { className: 'desc' });
      const go = h('span', { className: 'go', textContent: tick ? '✓' : '›' });
      go.setAttribute('aria-hidden', 'true');
      // The walkthrough's own description fills the card once it loads; a card without one still works.
      void this.options.describe?.(item.journey_id).then((d) => { desc.textContent = d.description ?? ''; }).catch(() => {});
      const card = h('button', { type: 'button', className: tick ? 'jcard done' : 'jcard', onclick: () => void this.pick(item.journey_id) },
        h('span', { className: 'label', textContent: item.label }), desc, go);
      return card;
    });
    const bar = h('div', { className: 'segs' }, ...list.items.map((i) => h('i', { className: done.has(i.journey_id) ? 'on' : '' })));
    bar.setAttribute('aria-hidden', 'true');
    const box = h('section', { className: 'checklist' },
      h('div', { className: 'head' }, h('p', { className: 'title', textContent: list.title || 'Get started' }), h('p', { className: 'meta', textContent: `${count} of ${list.items.length} done` })),
      bar,
      ...cards,
    );
    box.setAttribute('aria-label', list.title || 'Get started');
    this.log.append(box);
  }

  /** A click on a card is the visitor's own click on that walkthrough, so it starts (in guide mode, never driving). */
  private pick(journeyId: string) {
    if (this.previewing) return void this.bubble('bot', 'Preview only: here a visitor’s walkthrough would start.');
    this.toggle(false);
    this.options.onAccept(journeyId, 'guide');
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
      this.say(reply.textContent ?? '');
    } catch {
      stopWaiting();
      reply.textContent = FAILED_TEXT;
    } finally {
      this.busy = this.sendButton.disabled = false;
    }
  }

  private async post(text: string): Promise<Response> {
    if (!this.token) {
      const res = await this.startSession();
      if (!res.ok) return res;
    }
    return fetch(`${this.options.api}/v1/chat/message`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.token}` },
      body: JSON.stringify({ text, path: location.pathname }),
    });
  }

  private async startSession(): Promise<Response> {
    const res = await fetch(`${this.options.api}/v1/chat/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agent_id: this.options.agent }),
    });
    if (res.ok) this.setToken(((await res.json()) as { session_token: string }).session_token);
    return res;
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
