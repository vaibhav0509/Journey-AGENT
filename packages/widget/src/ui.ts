import type { JourneyVersion } from '@journey-agent/step-format';
import { HOST_TAG } from './finder.ts';

export type Mode = 'guide' | 'drive';

export interface PointOptions {
  narration: string;
  position: number;
  total: number;
  mode: Mode;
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
.launcher{position:fixed;right:16px;bottom:16px;width:48px;height:48px;border-radius:50%;border:none;background:var(--a,#3346d3);color:#fff;font:600 20px/1 system-ui,sans-serif;z-index:2147483645;box-shadow:0 4px 14px rgba(0,0,0,.2)}
.panel{position:fixed;right:16px;bottom:76px;width:340px;max-width:calc(100vw - 32px);height:440px;max-height:calc(100vh - 100px);display:flex;flex-direction:column;background:#fff;color:#161a22;border:1px solid #d9dde5;border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.18);z-index:2147483645}
.panel header{display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border-bottom:1px solid #d9dde5;font-weight:600}
.log{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px}
.msg{padding:7px 10px;border-radius:10px;max-width:85%;white-space:pre-wrap;overflow-wrap:anywhere}
.msg.user{align-self:flex-end;background:var(--a,#3346d3);color:#fff}
.msg.bot{align-self:flex-start;background:#eef0f4}
.offer{border:1px solid var(--a,#3346d3);border-radius:10px;padding:10px;background:color-mix(in srgb,var(--a,#3346d3) 10%,#fff);display:flex;flex-direction:column;gap:6px}
.panel form{display:flex;gap:6px;padding:8px;border-top:1px solid #d9dde5}
.panel input{flex:1;min-width:0;border:1px solid #d9dde5;border-radius:6px;padding:7px 9px}
:host([data-position=left]) :is(.corner,.launcher,.panel,.greet){left:16px;right:auto}
.launcher.orb{width:58px;height:58px;padding:0;overflow:hidden;background:radial-gradient(circle,#fff 0 10%,color-mix(in srgb,var(--a,#3346d3) 35%,#fff) 24%,var(--a,#3346d3) 58%,color-mix(in srgb,var(--a,#3346d3) 55%,#000) 100%);box-shadow:0 0 16px 3px color-mix(in srgb,var(--a,#3346d3) 60%,transparent),0 0 38px 10px color-mix(in srgb,var(--a,#3346d3) 25%,transparent);animation:ja-glow 2.4s ease-in-out infinite;transition:transform .2s}
.launcher.orb:hover{transform:scale(1.08)}
.orb i{position:absolute;inset:-25%;border-radius:50%;pointer-events:none;mix-blend-mode:screen;background:conic-gradient(transparent 0 18%,rgba(255,255,255,.8) 24%,transparent 31% 50%,rgba(255,255,255,.6) 56%,transparent 63% 80%,rgba(255,255,255,.7) 86%,transparent 92%);animation:ja-spin 1.1s linear infinite}
.orb i:nth-child(2){inset:6%;opacity:.75;animation-duration:.7s;animation-direction:reverse}
.orb i:nth-child(3){inset:28%;mix-blend-mode:normal;background:radial-gradient(circle,#fff 0 30%,rgba(255,255,255,0) 72%);animation:ja-core 1.6s ease-in-out infinite}
@keyframes ja-spin{to{transform:rotate(360deg)}}
@keyframes ja-core{50%{transform:scale(1.3);opacity:.75}}
@keyframes ja-glow{50%{box-shadow:0 0 26px 8px color-mix(in srgb,var(--a,#3346d3) 70%,transparent),0 0 60px 18px color-mix(in srgb,var(--a,#3346d3) 30%,transparent)}}
.launcher.pill{width:auto;padding:0 18px;border-radius:24px;font-size:15px}
:host([data-layout=panel]) .panel{top:0;bottom:0;right:0;width:380px;height:auto;max-height:none;border-radius:0;border-width:0 0 0 1px}
:host([data-layout=panel][data-position=left]) .panel{left:0;right:auto;border-width:0 1px 0 0}
:host([data-layout=panel]) .launcher[aria-expanded=true]{display:none}
.greet{position:fixed;right:16px;bottom:76px;max-width:260px;background:#fff;color:#161a22;border:1px solid #d9dde5;border-radius:12px;padding:10px 32px 10px 12px;box-shadow:0 6px 18px rgba(0,0,0,.16);z-index:2147483645;cursor:pointer}
.greet button{position:absolute;top:4px;right:4px;border:0;padding:2px 7px;background:none}
.chips{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end}
.chip{border-color:var(--a,#3346d3);color:var(--a,#3346d3);border-radius:16px;padding:4px 11px;text-align:left}
.checklist{border:1px solid #d9dde5;border-radius:10px;padding:10px;display:flex;flex-direction:column;gap:4px}
.checklist ol{padding:0;list-style:none}
.checklist .item{width:100%;text-align:left;border:0;padding:6px 4px;border-radius:6px}
.checklist .item:hover{background:#eef0f4}
.checklist .item.done{color:#5b6372}
.panel header .sub{font-weight:400;font-size:12px;color:#5b6372}
.dots{display:inline-flex;gap:3px;margin-right:6px;vertical-align:middle}
.dots i{width:6px;height:6px;border-radius:50%;background:#8a91a0;animation:jab 1s infinite ease-in-out}
.dots i:nth-child(2){animation-delay:.15s}.dots i:nth-child(3){animation-delay:.3s}
@keyframes jab{0%,80%,100%{opacity:.3}40%{opacity:1}}
.foot{font-size:11px;color:#5b6372;text-align:center;padding:0 8px 8px}
.title{font-weight:600}
.meta{font-size:12px;color:#5b6372}
[hidden]{display:none!important}
p{margin:0}
ol{margin:0;padding-left:20px;display:flex;flex-direction:column;gap:4px}
.row{display:flex;gap:6px;flex-wrap:wrap}
button{cursor:pointer;border:1px solid #d9dde5;background:#fff;color:#161a22;border-radius:6px;padding:5px 10px;font-weight:500}
button.primary{background:var(--a,#3346d3);border-color:var(--a,#3346d3);color:#fff}
button:focus-visible{outline:2px solid var(--a,#3346d3);outline-offset:2px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media (prefers-reduced-motion:reduce){.cursor{transition:none}.dots i,.launcher.orb,.orb i{animation:none}.dots i{opacity:.7}}
`;

/** Builds an element; strings become text nodes, so nothing is ever parsed as HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: (Node | string)[]) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
}

export const button = (label: string, onclick: () => void, primary = false) =>
  h('button', { type: 'button', textContent: label, className: primary ? 'primary' : '', onclick });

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
    const buttons = [button('Stop', o.onStop), button('Next', o.onNext)];
    if (o.mode === 'guide' && !o.visitorOnly) buttons.push(button('Do it for me', o.onDrive, true));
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
