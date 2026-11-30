// Injected into every page of the recording browser. Shows the recording bar and hover trace,
// turns the author's clicks, typing and Enter presses into steps, and hands them to Node (record.ts).
import { HOST_TAG } from '@journey-agent/widget/finder';
import { actionable, isSensitive, labelOf, looksDestructive, selectorsFor, urlPattern } from './selectors.ts';

/** A step as captured in the page; Node adds the id and validates it. */
export interface CapturedStep {
  type: 'click' | 'type' | 'press';
  selector: string;
  fallback_selectors: string[];
  url_pattern: string;
  narration: string;
  destructive: boolean;
  value_source: { kind: 'none' } | { kind: 'ask_visitor' };
  key?: string;
  locale: string;
  unique: boolean;
}

interface RecorderState {
  count: number;
  paused: boolean;
  hideWidget: boolean;
}

declare global {
  interface Window {
    __jaRecord?(step: CapturedStep): Promise<RecorderState>;
    __jaUndo?(): Promise<RecorderState>;
    __jaPause?(): Promise<RecorderState>;
    __jaFinish?(): Promise<void>;
    __jaState?(): Promise<RecorderState>;
    __jaRecorderLoaded?: boolean;
    /** Re-reads the state; the remote sandbox calls it after switching Browse/Record from the dashboard. */
    __jaSync?(): void;
  }
}

const CSS = `
:host{all:initial}
*{box-sizing:border-box;font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif}
.bar{position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:2147483647;display:flex;align-items:center;gap:10px;background:#161a22;color:#fff;border-radius:999px;padding:6px 8px 6px 14px;box-shadow:0 6px 20px rgba(0,0,0,.3)}
.dot{width:9px;height:9px;border-radius:50%;background:#ff5a4e}
.paused .dot{background:#9aa2b2}
button{cursor:pointer;border:none;border-radius:999px;padding:5px 11px;background:#2e3441;color:#fff;font-weight:500}
button.finish{background:#3346d3}
button:focus-visible{outline:2px solid #8a98ff;outline-offset:2px}
.outline{position:fixed;z-index:2147483646;border:2px dashed #e89a00;border-radius:4px;pointer-events:none}
.tip{position:fixed;z-index:2147483647;max-width:min(520px,90vw);background:#161a22;color:#fff;border-radius:6px;padding:5px 8px;font:12px/1.35 ui-monospace,Menlo,monospace;pointer-events:none;overflow-wrap:anywhere}
.warn{color:#ffb52e}
.flash{position:fixed;z-index:2147483647;bottom:16px;left:50%;transform:translateX(-50%);background:#161a22;color:#fff;border-radius:8px;padding:8px 12px}
`;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: (Node | string)[]) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
}

function start() {
  const host = document.createElement('journey-recorder-root');
  const root = host.attachShadow({ mode: 'open' });
  const label = h('span');
  const pause = h('button', { type: 'button', textContent: 'Pause' });
  const undo = h('button', { type: 'button', textContent: 'Undo last' });
  const finish = h('button', { type: 'button', className: 'finish', textContent: 'Finish' });
  const bar = h('div', { className: 'bar' }, h('span', { className: 'dot' }), label, pause, undo, finish);
  const outline = h('div', { className: 'outline', hidden: true });
  const tip = h('div', { className: 'tip', hidden: true });
  const flash = h('div', { className: 'flash', hidden: true });
  root.append(h('style', { textContent: `${CSS}[hidden]{display:none!important}` }), bar, outline, tip, flash);
  document.documentElement.append(host);

  let state: RecorderState = { count: 0, paused: false, hideWidget: true };
  // A constructed sheet, so sites whose CSP blocks inline styles still hide it.
  const hideWidget = new CSSStyleSheet();
  hideWidget.replaceSync(`html[data-ja-hide-widget] ${HOST_TAG}{display:none!important}`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, hideWidget];
  const show = (s: RecorderState) => {
    state = s;
    document.documentElement.toggleAttribute('data-ja-hide-widget', s.hideWidget);
    bar.classList.toggle('paused', s.paused);
    label.textContent = s.paused ? `Paused · ${s.count} steps` : `Recording · ${s.count} steps`;
    pause.textContent = s.paused ? 'Resume' : 'Pause';
  };
  let flashTimer = 0;
  const notify = (text: string) => {
    flash.textContent = text;
    flash.hidden = false;
    clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => (flash.hidden = true), 2500);
  };
  window.__jaSync = () => void window.__jaState?.().then(show);
  window.__jaSync();
  pause.onclick = () => void window.__jaPause?.().then(show);
  undo.onclick = () => void window.__jaUndo?.().then((s) => (show(s), notify('Removed the last step')));
  finish.onclick = () => {
    label.textContent = 'Saving…';
    void window.__jaFinish?.();
  };

  const ours = (e: Event) => e.composedPath().includes(host);
  const record = (step: Omit<CapturedStep, 'locale'>) => {
    if (state.paused) return;
    void window.__jaRecord?.({ ...step, locale: document.documentElement.lang || 'en' }).then((s) => {
      show(s);
      notify(step.unique ? `Step ${s.count}: ${step.narration}` : `Step ${s.count} saved, but its selector is not unique: check it`);
    });
  };
  const base = (el: Element) => {
    const sel = selectorsFor(el);
    return { selector: sel.selector, fallback_selectors: sel.fallbacks, url_pattern: urlPattern(location.pathname), unique: sel.unique };
  };
  const textLike = (el: Element) =>
    el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement ||
    (el instanceof HTMLInputElement && !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image'].includes(el.type));

  // Hover trace: outline the element and show the selector that would be saved.
  let hovered: Element | null = null;
  document.addEventListener('mousemove', (e) => {
    if (ours(e) || state.paused) {
      outline.hidden = tip.hidden = true;
      hovered = null;
      return;
    }
    const el = actionable(e.target as Element);
    const r = el.getBoundingClientRect();
    Object.assign(outline.style, { left: `${r.left - 3}px`, top: `${r.top - 3}px`, width: `${r.width + 6}px`, height: `${r.height + 6}px` });
    Object.assign(tip.style, { left: `${Math.max(4, r.left)}px`, top: `${r.bottom + 6 + 40 < innerHeight ? r.bottom + 6 : Math.max(4, r.top - 40)}px` });
    outline.hidden = tip.hidden = false;
    if (el === hovered) return; // selectors only change when the element does
    hovered = el;
    const sel = selectorsFor(el);
    tip.replaceChildren(
      sel.selector,
      sel.unique ? ' · unique' : h('span', { className: 'warn', textContent: ' · not unique, check this step' }),
      isSensitive(el) ? h('span', { className: 'warn', textContent: ' · password/payment: never recorded' }) : '',
    );
  }, { capture: true, passive: true });

  // Capture phase, so the step is recorded before the page reacts (and possibly navigates).
  document.addEventListener('click', (e) => {
    if (!e.isTrusted || ours(e)) return;
    const el = actionable(e.target as Element);
    if (textLike(el)) return; // typing into it becomes a "type" step on change
    const name = labelOf(el);
    record({ type: 'click', ...base(el), narration: `Click ${name}.`, destructive: looksDestructive(name), value_source: { kind: 'none' } });
  }, true);

  // Values are compared here only to know whether the field changed; they are never sent or saved.
  const recordedValue = new WeakMap<Element, string>();
  const recordTyping = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) => {
    if (el.value === recordedValue.get(el)) return;
    recordedValue.set(el, el.value);
    if (isSensitive(el)) return notify('Password and payment fields are never recorded');
    // The visitor types their own value when the walkthrough plays (plan 5.4).
    record({ type: 'type', ...base(el), narration: `Fill in ${labelOf(el)}.`, destructive: false, value_source: { kind: 'ask_visitor' } });
  };
  document.addEventListener('focusin', (e) => {
    const el = e.target as Element;
    if (textLike(el)) recordedValue.set(el, (el as HTMLInputElement).value);
  }, true);
  document.addEventListener('change', (e) => {
    const el = e.target as Element;
    if (e.isTrusted && !ours(e) && textLike(el)) recordTyping(el as HTMLInputElement);
  }, true);

  document.addEventListener('keydown', (e) => {
    const el = e.target as Element;
    if (!e.isTrusted || ours(e) || e.key !== 'Enter' || !(el instanceof HTMLInputElement) || !textLike(el) || isSensitive(el)) return;
    recordTyping(el); // Enter fires before change: keep "fill in" before "press Enter"
    record({ type: 'press', ...base(el), key: 'Enter', narration: 'Press Enter.', destructive: false, value_source: { kind: 'none' } });
  }, true);
}

if (window.top === window && !window.__jaRecorderLoaded) {
  window.__jaRecorderLoaded = true;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
}
