import type { JourneyVersion } from '@journey-agent/step-format';
import { HOST_TAG } from './finder.ts';

export type Mode = 'guide' | 'drive';

export interface PointOptions {
  narration: string;
  position: number;
  total: number;
  mode: Mode;
  /** What the visitor chose at the start. "Show me" (guide): Stop and Next. "Do it for me" (drive): only Stop while it drives; Do it for me and Stop when paused. */
  assist: Mode;
  /** The visitor must do this step themselves (destructive, sensitive or asks for their input). */
  visitorOnly: boolean;
  onStop(): void;
  onNext(): void;
  onDrive(): void;
}

const CSS = `
:host{all:initial}
*{box-sizing:border-box;font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
.ring{position:fixed;border:3px solid #e89a00;border-radius:6px;box-shadow:0 0 0 9999px rgba(10,14,22,.3);pointer-events:none;z-index:2147483646}
.cursor{position:fixed;left:0;top:0;width:0;height:0;border-left:13px solid #161a22;border-top:8px solid transparent;border-bottom:8px solid transparent;filter:drop-shadow(0 0 1.5px #fff);pointer-events:none;z-index:2147483647;transition:transform .5s ease}
.card{position:fixed;z-index:2147483647;background:#fff;color:#161a22;border:1px solid #d9dde5;border-radius:10px;padding:12px 14px;width:270px;max-width:calc(100vw - 32px);box-shadow:0 8px 24px rgba(0,0,0,.18);display:flex;flex-direction:column;gap:8px}
.corner{right:16px;bottom:76px}
.launcher{position:fixed;right:16px;bottom:16px;width:56px;height:56px;padding:0;border-radius:50%;border:none;display:grid;place-items:center;overflow:hidden;background:var(--a,#3346d3);color:#fff;font:600 15px/1 system-ui,sans-serif;z-index:2147483645;box-shadow:0 4px 14px rgba(0,0,0,.2);transition:transform .2s;animation:var(--glow,none),var(--move,none)}
.launcher:hover{transform:scale(1.07)}
.launcher>*{grid-area:1/1}
.panel{position:fixed;right:16px;bottom:76px;width:340px;max-width:calc(100vw - 32px);height:440px;max-height:calc(100vh - 100px);display:flex;flex-direction:column;background:#fff;color:#161a22;border:1px solid #d9dde5;border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.18);z-index:2147483645}
.panel header{display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border-bottom:1px solid #d9dde5;font-weight:600}
.log{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px}
.msg{padding:7px 10px;border-radius:10px;max-width:85%;white-space:pre-wrap;overflow-wrap:anywhere}
.msg.user{align-self:flex-end;background:var(--a,#3346d3);color:#fff}
.msg.bot{align-self:flex-start;background:#eef0f4}
.sources{align-self:flex-start;font-size:12px;color:#5b6170;margin-top:-4px}.sources a{color:var(--a,#3346d3)}
.offer{border:1px solid var(--a,#3346d3);border-radius:10px;padding:10px;background:color-mix(in srgb,var(--a,#3346d3) 10%,#fff);display:flex;flex-direction:column;gap:6px}
.panel form{display:flex;gap:6px;padding:8px;border-top:1px solid #d9dde5}
.panel input{flex:1;min-width:0;border:1px solid #d9dde5;border-radius:6px;padding:7px 9px}
:host([data-position=left]) :is(.corner,.launcher,.panel,.greet){left:16px;right:auto}
.launcher.pill{display:block;width:auto;max-width:calc(100vw - 32px);height:48px;padding:0 20px;border-radius:24px;line-height:48px;white-space:nowrap;text-overflow:ellipsis}
.glyph,.face{position:relative;width:26px;height:20px;background:#fff;border-radius:7px;display:flex;gap:4px;justify-content:center;align-items:center}
.glyph:after{content:"";position:absolute;left:4px;bottom:-5px;width:8px;height:7px;background:#fff;clip-path:polygon(0 0,100% 0,0 100%)}
.glyph i{width:4px;height:4px;border-radius:50%;background:var(--a,#3346d3)}
.typing .glyph i{animation:ja-type 1.2s ease-in-out infinite}.typing .glyph i:nth-child(2){animation-delay:.15s}.typing .glyph i:nth-child(3){animation-delay:.3s}
.face{width:30px;height:22px;border-radius:8px;gap:8px;margin-top:6px}
.face:before{content:"";position:absolute;left:14px;top:-6px;width:2px;height:6px;background:#fff}
.face:after{content:"";position:absolute;left:12px;top:-11px;width:6px;height:6px;border-radius:50%;background:#fff;animation:ja-core 1.6s ease-in-out infinite}
.face i{width:6px;height:8px;border-radius:3px;background:var(--a,#3346d3);animation:ja-blink 4s infinite}
.launcher.orb{--o:var(--a,#3346d3);--glow:ja-glow 2.4s ease-in-out infinite;width:58px;height:58px;background:radial-gradient(circle,#fff 0 10%,color-mix(in srgb,var(--o) 35%,var(--h,#fff)) 24%,var(--o) 58%,color-mix(in srgb,var(--o) 55%,#000) 100%);box-shadow:0 0 16px 3px color-mix(in srgb,var(--o) 60%,transparent),0 0 38px 10px color-mix(in srgb,var(--o) 25%,transparent)}
.orb i{position:absolute;inset:-25%;border-radius:50%;pointer-events:none;mix-blend-mode:screen;background:conic-gradient(transparent 0 18%,rgba(255,255,255,.8) 24%,transparent 31% 50%,rgba(255,255,255,.6) 56%,transparent 63% 80%,rgba(255,255,255,.7) 86%,transparent 92%);animation:ja-spin 1.1s linear infinite}
.orb i:nth-child(2){inset:6%;opacity:.75;animation-duration:.7s;animation-direction:reverse}
.orb i:nth-child(3){inset:28%;mix-blend-mode:normal;background:radial-gradient(circle,#fff 0 30%,rgba(255,255,255,0) 72%);animation:ja-core 1.6s ease-in-out infinite}
.launcher.flame{--o:#ff4d1a;--h:#ffd23f;--glow:ja-flick 1.3s linear infinite}
.flame i{background:conic-gradient(transparent 0 12%,rgba(255,220,90,.95) 20%,transparent 30% 45%,rgba(255,120,40,.9) 55%,transparent 66% 78%,rgba(255,240,150,.9) 88%,transparent 96%);animation-duration:1.6s}
.launcher.storm{--o:#1fa8ff;--h:#e6f7ff;--glow:ja-flick .9s steps(3) infinite}
.storm i{background:conic-gradient(transparent 0 9%,#fff 10% 11.5%,transparent 13% 38%,#e9f9ff 39% 40.5%,transparent 42% 71%,#fff 72% 73%,transparent 75%);animation:ja-spin .8s linear infinite,ja-zap 1.1s steps(1) infinite}
.launcher.nebula{--o:#8a4dff;--h:#ffb3ec}
.nebula i{background:conic-gradient(transparent,rgba(255,170,235,.75),transparent 38%,rgba(150,200,255,.7),transparent 72%,rgba(255,255,255,.5),transparent);filter:blur(1.5px);animation-duration:4s}
.nebula i:nth-child(2){animation-duration:2.6s}
.m-float{--move:ja-float 3s ease-in-out infinite}.m-pulse{--move:ja-pulse 2.4s ease-in-out infinite}.m-wiggle{--move:ja-wiggle 4s ease-in-out infinite}
@keyframes ja-spin{to{transform:rotate(360deg)}}
@keyframes ja-core{50%{transform:scale(1.3);opacity:.75}}
@keyframes ja-glow{50%{box-shadow:0 0 26px 8px color-mix(in srgb,var(--o) 70%,transparent),0 0 60px 18px color-mix(in srgb,var(--o) 30%,transparent)}}
@keyframes ja-flick{0%,100%{box-shadow:0 0 16px 3px color-mix(in srgb,var(--o) 60%,transparent),0 0 38px 10px color-mix(in srgb,var(--o) 25%,transparent)}35%{box-shadow:0 0 24px 7px color-mix(in srgb,var(--o) 75%,transparent),0 0 52px 14px color-mix(in srgb,var(--o) 35%,transparent)}60%{box-shadow:0 0 12px 2px color-mix(in srgb,var(--o) 55%,transparent),0 0 30px 8px color-mix(in srgb,var(--o) 20%,transparent)}}
@keyframes ja-zap{0%,100%{opacity:1}40%{opacity:.25}45%{opacity:1}70%{opacity:.5}}
@keyframes ja-type{30%{transform:translateY(-3px)}60%{transform:none}}
@keyframes ja-blink{0%,92%,100%{transform:none}96%{transform:scaleY(.1)}}
@keyframes ja-float{50%{translate:0 -6px}}
@keyframes ja-pulse{0%,55%,100%{scale:1}65%{scale:1.12}75%{scale:.97}85%{scale:1.05}}
@keyframes ja-wiggle{0%,78%,100%{rotate:0deg}82%{rotate:-12deg}86%{rotate:10deg}90%{rotate:-6deg}94%{rotate:3deg}}
:host([data-layout=panel]) .panel{top:0;bottom:0;right:0;width:380px;height:auto;max-height:none;border-radius:0;border-width:0 0 0 1px}
:host([data-layout=panel][data-position=left]) .panel{left:0;right:auto;border-width:0 1px 0 0}
:host([data-layout=panel]) .launcher[aria-expanded=true]{display:none}
.greet{position:fixed;right:16px;bottom:76px;max-width:260px;background:#fff;color:#161a22;border:1px solid #d9dde5;border-radius:12px;padding:10px 32px 10px 12px;box-shadow:0 6px 18px rgba(0,0,0,.16);z-index:2147483645;cursor:pointer}
.greet button{position:absolute;top:4px;right:4px;border:0;padding:2px 7px;background:none}
.chips{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end}
.chip{border-color:var(--a,#3346d3);color:var(--a,#3346d3);border-radius:16px;padding:4px 11px;text-align:left}
.checklist{display:flex;flex-direction:column;gap:8px}
.checklist .head{display:flex;justify-content:space-between;align-items:baseline;gap:8px}
.checklist .head p{margin:0}
.segs{display:flex;gap:4px}.segs i{flex:1;height:4px;border-radius:2px;background:#d9dde5}.segs i.on{background:var(--a,#3346d3)}
.jcard{display:grid;grid-template-columns:1fr auto;gap:2px 10px;width:100%;text-align:left;border:1px solid #d9dde5;border-radius:10px;padding:10px 12px;background:#fff;color:#161a22;cursor:pointer}
.jcard:hover{border-color:var(--a,#3346d3)}
.jcard .label{font-weight:600}
.jcard .desc{grid-column:1;font-size:12px;color:#5b6372}
.jcard .go{grid-row:1/3;grid-column:2;align-self:center;color:var(--a,#3346d3);font-weight:700}
.jcard.done{background:#f4f5f8;color:#5b6372}.jcard.done .label{font-weight:500}
.panel header .sub{font-weight:400;font-size:12px;color:#5b6372}
.dots{display:inline-flex;gap:3px;margin-right:6px;vertical-align:middle}
.dots i{width:6px;height:6px;border-radius:50%;background:#8a91a0;animation:jab 1s infinite ease-in-out}
.dots i:nth-child(2){animation-delay:.15s}.dots i:nth-child(3){animation-delay:.3s}
@keyframes jab{0%,80%,100%{opacity:.3}40%{opacity:1}}
.foot{font-size:11px;color:#5b6372;text-align:center;padding:0 8px 8px}
.mark{position:absolute;right:10px;bottom:0;font-size:9px;line-height:1.2;color:transparent;user-select:text;-webkit-user-select:text}.mark::selection{color:#5b6372;background:#d9dde5}
.title{font-weight:600}
.meta{font-size:12px;color:#5b6372}
[hidden]{display:none!important}
p{margin:0}
ol{margin:0;padding-left:20px;display:flex;flex-direction:column;gap:4px}
.row{display:flex;gap:6px;flex-wrap:wrap}
button{cursor:pointer;border:1px solid #d9dde5;background:#fff;color:#161a22;border-radius:6px;padding:5px 10px;font-weight:500}
button.primary{background:var(--a,#3346d3);border-color:var(--a,#3346d3);color:#fff}
button:focus-visible{outline:2px solid var(--a,#3346d3);outline-offset:2px}
.tools{display:flex;gap:6px;align-items:center}
.voice{display:grid;place-items:center;width:34px;min-height:32px;padding:0;flex:none}.voice svg{width:18px;height:18px;fill:currentColor}
.voice[aria-pressed=true]{background:var(--a,#3346d3);border-color:var(--a,#3346d3);color:#fff}
.mic[aria-pressed=true]{animation:ja-pulse 1.2s ease-in-out infinite}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media (prefers-reduced-motion:reduce){.cursor{transition:none}.dots i{animation:none}.mic{animation:none!important}.launcher,.launcher *,.launcher :before,.launcher :after{animation:none!important}.dots i{opacity:.7}}
`;

/** Builds an element; strings become text nodes, so nothing is ever parsed as HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: (Node | string)[]) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
}

export const button = (label: string, onclick: () => void, primary = false) =>
  h('button', { type: 'button', textContent: label, className: primary ? 'primary' : '', onclick });

/** A fixed icon (path data from our own code, never page or LLM text) for a button that has an aria-label. */
export function icon(d: string) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

/** Everything the visitor sees, drawn in a Shadow DOM so host CSS and ours stay apart. */
export class Ui {
  readonly host = document.createElement(HOST_TAG);
  /** The chat lives here, so ending a walkthrough (which clears `layer`) leaves it alone. */
  readonly dock = h('div');
  private readonly layer = h('div');
  private readonly live = h('div', { className: 'sr' });
  private target: Element | null = null;
  private bubble: HTMLElement | null = null;
  private frame = 0;

  constructor(position: 'left' | 'right' = 'right') {
    this.host.dataset.position = position;
    const root = this.host.attachShadow({ mode: 'open' });
    this.live.setAttribute('aria-live', 'polite');
    // A constructed sheet also works on sites whose CSP blocks inline <style>; old browsers get the element.
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];
    } catch {
      root.append(h('style', { textContent: CSS }));
    }
    root.append(this.live, this.dock, this.layer);
    document.body.append(this.host);
  }

  /** The author's colour and layout (from the agent's appearance settings). */
  look(color: string, layout: 'popover' | 'panel') {
    this.host.style.setProperty('--a', color);
    this.host.dataset.layout = layout;
  }

  offer(title: string, steps: number, onAccept: () => void, onDecline: () => void) {
    const accept = button('Show me', () => { this.clear(); onAccept(); }, true);
    this.show(
      this.card(
        title,
        h('p', { className: 'meta', textContent: `${steps} steps · you stay in control` }),
        h('div', { className: 'row' }, accept, button('No thanks', () => { this.clear(); onDecline(); })),
      ),
    );
    accept.focus();
  }

  point(el: Element | null, o: PointOptions) {
    this.clear();
    const status = o.visitorOnly ? ' · you do this one' : o.mode === 'drive' ? ' · doing it for you' : '';
    const canDrive = o.assist === 'drive' && !o.visitorOnly;
    const buttons = [button('Stop', o.onStop)];
    if (canDrive && o.mode === 'guide') buttons.push(button('Do it for me', o.onDrive, true));
    // Next is for Show me only, and it only moves the walkthrough on: it never clicks for the visitor. A Do it for me session
    // never has one: the widget does the steps, and Stop is the visitor's only control while it runs.
    if (o.assist === 'guide') buttons.push(button('Next', o.onNext));
    const narration = o.visitorOnly && o.mode === 'drive' ? `${o.narration} I won't do this one for you.` : o.narration;
    this.bubble = h(
      'div',
      { className: 'card' },
      h('p', { className: 'meta', textContent: `Step ${o.position} of ${o.total}${status}` }),
      h('p', { textContent: narration }),
      h('div', { className: 'row' }, ...buttons),
    );
    this.live.textContent = `Step ${o.position} of ${o.total}. ${narration}`;
    if (!el) {
      this.bubble.classList.add('corner');
      this.show(this.bubble);
      return;
    }
    this.target = el;
    this.show(h('div', { className: 'ring' }), h('div', { className: 'cursor' }), this.bubble);
    this.track();
  }

  /** Shown while the next item is being looked for, so a press on Next never seems to do nothing; Stop still works. */
  looking(position: number, total: number, onStop: () => void) {
    this.clear();
    const text = 'Looking for it on this page…';
    this.live.textContent = `Step ${position} of ${total}. ${text}`;
    this.show(this.card(`Step ${position} of ${total}`, h('p', { textContent: text }), h('div', { className: 'row' }, button('Stop', onStop))));
  }

  /** After Stop: where the visitor got to, with a button to carry on (a click, so consent still holds). */
  paused(title: string, position: number, total: number, narration: string, onResume: () => void) {
    this.clear();
    const text = `We got as far as step ${position} of ${total}: ${narration}`;
    this.live.textContent = `Paused. ${text}`;
    const resume = button('Pick up where we left off', () => { this.clear(); onResume(); }, true);
    this.show(
      this.card('Paused', h('p', { className: 'meta', textContent: title }), h('p', { textContent: text }), h('div', { className: 'row' }, resume, button('Close', () => this.clear()))),
    );
    resume.focus();
  }

  /** The visitor is on a later or earlier step's page: offer to carry on from there (a click, so consent still holds). */
  offTrack(title: string, position: number, total: number, narration: string, onGo: () => void) {
    this.clear();
    const text = `This looks like step ${position} of ${total}: ${narration}`;
    this.live.textContent = `You moved on. ${text}`;
    const go = button('Continue from here', () => { this.clear(); onGo(); }, true);
    this.show(
      this.card('Looks like you moved on', h('p', { className: 'meta', textContent: title }), h('p', { textContent: text }), h('div', { className: 'row' }, go, button('Close', () => this.clear()))),
    );
    go.focus();
  }

  message(text: string) {
    this.clear();
    this.live.textContent = text;
    this.show(this.card(text, h('div', { className: 'row' }, button('Close', () => this.clear()))));
  }

  /** Narrow screens: no cursor, just the steps as text (plan 5.3 Mobile). */
  list(journey: JourneyVersion) {
    this.clear();
    const steps = h('ol', {}, ...journey.steps.map((s) => h('li', { textContent: s.narration })));
    this.show(this.card(journey.title, steps, h('div', { className: 'row' }, button('Close', () => this.clear()))));
  }

  clear() {
    cancelAnimationFrame(this.frame);
    this.target = null;
    this.bubble = null;
    this.live.textContent = '';
    this.layer.replaceChildren();
  }

  private card(title: string, ...kids: Node[]) {
    const card = h('section', { className: 'card corner' }, h('p', { className: 'title', textContent: title }), ...kids);
    card.setAttribute('aria-label', title);
    return card;
  }

  private show(...nodes: Node[]) {
    this.layer.replaceChildren(...nodes);
  }

  /** Keeps ring, cursor and bubble on the target while the page scrolls or reflows. */
  private track = () => {
    const [ring, cursor] = this.layer.children as unknown as HTMLElement[];
    if (!this.target || !this.bubble) return;
    const r = this.target.getBoundingClientRect();
    Object.assign(ring.style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
    cursor.style.transform = `translate(${r.left + r.width / 2}px, ${r.top + r.height / 2}px) rotate(-30deg)`;
    const b = this.bubble.getBoundingClientRect();
    const top = r.bottom + 12 + b.height <= innerHeight ? r.bottom + 12 : Math.max(8, r.top - 12 - b.height);
    const left = Math.max(8, Math.min(r.left, innerWidth - b.width - 8));
    Object.assign(this.bubble.style, { top: `${top}px`, left: `${left}px` });
    this.frame = requestAnimationFrame(this.track);
  };
}
