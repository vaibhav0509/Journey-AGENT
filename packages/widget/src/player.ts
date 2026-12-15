import { matchUrlPattern, parseJourney, type JourneyVersion, type Step } from '@journey-agent/step-format';
import { findStep } from './finder.ts';
import type { Mode, Ui } from './ui.ts';

const PROGRESS_KEY = 'journey-agent:progress';
const RESUME_TTL_MS = 30 * 60_000; // shortcut: plan leaves the inactivity timeout "to set"; move to agent config with the backend
const DRIVE_RESUME_MS = 15_000; // shortcut: a page that loads slower than this drops back to guide mode; tune with real sites
const LOOKING_AFTER_MS = 250; // how long a step may take to appear before the "looking for it" card replaces the last bubble
const DRIVE_PAUSE_MS = 500; // how long "Do it for me" shows each item before clicking it
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

type Outcome = 'next' | 'stop' | 'pause' | Mode;

interface Progress {
  journey: JourneyVersion;
  index: number;
  mode: Mode;
  /** What the visitor chose at the start: "Show me" (guide) shows only Stop, "Do it for me" (drive) shows Do it for me and Stop on every step. */
  assist: Mode;
}

let current: { run: AbortController; ui: Ui } | null = null;
export type ProgressStatus = 'started' | 'step' | 'done' | 'stopped' | 'failed';
let report: ((journeyId: string, status: ProgressStatus, step: number) => void) | null = null;

/** Called as a walkthrough moves: the chat's checklist and the Monitor tab use it. `step` is the step reached (1-based). */
export function onProgress(fn: typeof report) {
  report = fn;
}

let narrate: ((text: string | null) => void) | null = null;

/** The chat reads a step's narration aloud when the visitor has turned voice on; `null` means stop talking (step over). */
export function onNarrate(fn: typeof narrate) {
  narrate = fn;
}

// The whole journey is stored with the progress, so a resumed walkthrough always finishes on the version it started (plan 5.7).
function save(p: Progress) {
  try {
    sessionStorage.setItem(PROGRESS_KEY, JSON.stringify({ ...p, at: Date.now() }));
  } catch {
    // storage blocked: the walkthrough still works on this page, it just won't resume after a page load
  }
}

function clearProgress() {
  try {
    sessionStorage.removeItem(PROGRESS_KEY);
  } catch {
    // nothing to clear
  }
}

/** Reads saved progress; anything invalid or expired is dropped (the host page can write to sessionStorage too). */
export function loadProgress(): Progress | null {
  try {
    const p = JSON.parse(sessionStorage.getItem(PROGRESS_KEY) ?? 'null');
    if (!p || typeof p.at !== 'number' || Date.now() - p.at > RESUME_TTL_MS) return null;
    const journey = parseJourney(p.journey);
    if (!Number.isInteger(p.index) || p.index < 0 || p.index >= journey.steps.length) return null;
    // "Do it for me" only carries over a page load that follows its own click (plan 5.3 Drive mode); an older save comes back as guide.
    const fresh = Date.now() - p.at <= DRIVE_RESUME_MS;
    return { journey, index: p.index, mode: p.mode === 'drive' && fresh ? 'drive' : 'guide', assist: p.assist === 'drive' ? 'drive' : 'guide' };
  } catch {
    clearProgress();
    return null;
  }
}

/** Ends any walkthrough and removes its UI. */
export function stop() {
  current?.run.abort();
  current?.ui.clear();
  current = null;
  clearProgress();
}

function end(ui: Ui, text: string) {
  current = null;
  clearProgress();
  ui.message(text);
}

const HOMED_KEY = 'journey-agent:homed';
const START_WAIT_MS = 8000;

/**
 * A walkthrough started from the wrong page would not find its first step. If the first step's page isn't this one, the
 * widget gets to the journey's start page first: it clicks `start_click` (say the sidebar's Home) like the visitor would,
 * or loads the start page's path when there is none or it isn't found. Same origin only (plan 5.3 Go to URL), whatever
 * host start_url names. A page load resumes from the saved progress. The one-time flag stops a loop when the site
 * redirects the start page somewhere else. Returns true when the page is being replaced.
 */
async function goToStart(journey: JourneyVersion, mode: Mode, assist: Mode): Promise<boolean> {
  const first = journey.steps[0];
  try {
    const here = !journey.start_url || !first || matchUrlPattern(first.url_pattern, location.pathname);
    if (here || sessionStorage.getItem(HOMED_KEY) === journey.journey_id) return (sessionStorage.removeItem(HOMED_KEY), false);
    sessionStorage.setItem(HOMED_KEY, journey.journey_id);
    save({ journey, index: 0, mode, assist });
  } catch {
    return false; // storage blocked: it couldn't resume after the page load, so stay and play from here
  }
  const target = new URL(new URL(journey.start_url!, location.href).pathname, location.origin);
  const home = journey.start_click
    ? await findStep(
        { id: 'start', type: 'click', selector: journey.start_click, fallback_selectors: [], url_pattern: '*', narration: '', on_fail: 'stop', destructive: false, value_source: { kind: 'none' }, timeout_ms: 1500 },
        new AbortController().signal,
      )
    : null;
  if (home) {
    (home.el as HTMLElement).click();
    // A single-page app changes the route with no page load, and the walkthrough carries on here.
    for (let waited = 0; waited < START_WAIT_MS; waited += 100) {
      if (matchUrlPattern(first.url_pattern, location.pathname)) return (sessionStorage.removeItem(HOMED_KEY), false);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  location.assign(target.href);
  return true;
}

/**
 * Where the visitor really is: the nearest other step, later ones first, whose page is this one and whose element is here
 * right now. Wildcard pages prove nothing, so they never count. No model: URL pattern plus selectors only.
 * shortcut: a visitor who left the journey's pages entirely gets no offer; an AI "where am I" fallback could cover it
 * later, but it must only suggest a step and keep the visitor's click.
 */
async function resync(journey: JourneyVersion, from: number, signal: AbortSignal): Promise<number | null> {
  const later = journey.steps.map((_, i) => i).filter((i) => i > from);
  const earlier = journey.steps.map((_, i) => i).filter((i) => i < from).reverse();
  for (const i of [...later, ...earlier]) {
    const s = journey.steps[i];
    if (s.type === 'goto' || s.url_pattern === '*' || !matchUrlPattern(s.url_pattern, location.pathname)) continue;
    if (await findStep({ ...s, timeout_ms: 0 }, signal)) return i; // timeout 0: one look, no waiting
  }
  return null;
}

/** Plays a journey from `start`. Only call after the visitor accepted the offer (plan 5.3 Consent). */
export async function play(ui: Ui, journey: JourneyVersion, start: number, startMode: Mode, assist: Mode = startMode): Promise<void> {
  stop();
  if (start === 0 && (await goToStart(journey, startMode, assist))) return;
  const run = new AbortController();
  current = { run, ui };
  let mode = startMode;
  let index = start;
  const tell = (status: ProgressStatus) => report?.(journey.journey_id, status, index + (status === 'step' ? 1 : 0));
  if (start === 0) tell('started');
  while (index < journey.steps.length) {
    const step = journey.steps[index];
    save({ journey, index, mode, assist });
    tell('step');
    // "Do it for me" carries on by itself, also across a page load (that save is fresh for DRIVE_RESUME_MS), until the visitor
    // takes over, presses Stop, or reaches a step only they can do. A step the visitor did themselves keeps the mode they were in.
    const advance = () => save({ journey, index: index + 1, mode, assist });

    let el: Element | null = null;
    if (step.type !== 'goto') {
      // Not found at once (a page still loading, or a step skipped with Next): say so after a moment instead of leaving the last bubble up.
      const waiting = setTimeout(() => ui.looking(index + 1, journey.steps.length, () => (tell('stopped'), stop())), LOOKING_AFTER_MS);
      const found = await findStep(step, run.signal).finally(() => clearTimeout(waiting));
      if (run.signal.aborted) return;
      if (!found) {
        if (step.on_fail === 'continue') {
          index++;
          continue;
        }
        const at = await resync(journey, index, run.signal);
        if (run.signal.aborted) return;
        if (at !== null) {
          // Lost, not broken: offer to carry on from the step this page belongs to. Playing it is the visitor's click (plan 5.3 Consent).
          tell('stopped');
          stop();
          const s = journey.steps[at];
          return ui.offTrack(journey.title, at + 1, journey.steps.length, s.narration, () => void play(ui, journey, at, 'guide', assist).catch((e) => console.error('[journey-agent]', e)));
        }
        tell('failed');
        return end(ui, "I can't find the next step on this page. It may have changed, so I stopped the walkthrough.");
      }
      el = found.el;
    }

    const outcome = await doStep(ui, step, el, index + 1, journey.steps.length, mode, assist, run.signal, advance);
    if (run.signal.aborted) return; // another walkthrough replaced this one
    if (outcome === 'stop') return (tell('stopped'), stop());
    if (outcome === 'pause') {
      tell('stopped');
      stop();
      // Resuming is a visitor click; if they left the step's page, start over from the first step (it goes to the start page).
      const at = matchUrlPattern(step.url_pattern, location.pathname) ? index : 0;
      return ui.paused(journey.title, index + 1, journey.steps.length, step.narration, () => void play(ui, journey, at, 'guide', assist).catch((e) => console.error('[journey-agent]', e)));
    }
    if (outcome === 'next') index++;
    else mode = outcome; // switched between guide and drive: redo this step in the new mode
  }
  tell('done');
  end(ui, `Done: ${journey.title}.`);
}

function isSensitive(el: Element): boolean {
  const autocomplete = el.getAttribute('autocomplete') ?? '';
  return (el instanceof HTMLInputElement && el.type === 'password') || /^cc-|password/.test(autocomplete);
}

function isTypeable(el: Element): el is HTMLInputElement | HTMLTextAreaElement {
  return el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['file', 'checkbox', 'radio', 'button', 'submit', 'reset'].includes(el.type));
}

/** Steps the widget must never perform itself, in any mode (plan 5.3 safety rules). */
function visitorOnly(step: Step, el: Element | null): boolean {
  if (step.destructive) return true;
  if (step.type !== 'type') return false;
  return step.value_source.kind !== 'static' || !el || !isTypeable(el) || isSensitive(el);
}

function act(step: Step, el: Element | null) {
  switch (step.type) {
    case 'click':
      (el as HTMLElement).click();
      break;
    case 'type': {
      const input = el as HTMLInputElement | HTMLTextAreaElement;
      const value = step.value_source.kind === 'static' ? step.value_source.value : '';
      // Native setter + events so framework-controlled inputs (React etc.) see the change.
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      break;
    }
    case 'press':
      el?.dispatchEvent(new KeyboardEvent('keydown', { key: step.key, bubbles: true }));
      el?.dispatchEvent(new KeyboardEvent('keyup', { key: step.key, bubbles: true }));
      break;
    case 'hover':
      el?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      break;
    case 'goto':
      location.assign(new URL(step.url!, location.href).href);
      break;
    default:
      break; // highlight, scroll, wait: pointing at the element is the whole step
  }
}

function doStep(
  ui: Ui, step: Step, el: Element | null, position: number, total: number, mode: Mode, assist: Mode, signal: AbortSignal, advance: () => void,
): Promise<Outcome> {
  return new Promise((resolve) => {
    const cleanups: (() => void)[] = [];
    const on = (target: EventTarget, type: string, fn: (e: Event) => void) => {
      target.addEventListener(type, fn, true);
      cleanups.push(() => target.removeEventListener(type, fn, true));
    };
    const finish = (outcome: Outcome) => {
      narrate?.(null); // never talk over the next step
      cleanups.forEach((fn) => fn());
      resolve(outcome);
    };
    const fromVisitor = (e: Event) => e.isTrusted && !e.composedPath().includes(ui.host);
    on(signal, 'abort', () => finish('stop'));

    if (step.type === 'goto' && new URL(step.url!, location.href).origin !== location.origin) {
      // shortcut: same origin only until allowed_domains comes from the agent config (plan 5.3 Go to URL)
      ui.message("This step leaves the site, so I stopped the walkthrough.");
      return finish('stop');
    }

    const onlyVisitor = visitorOnly(step, el);
    const driving = mode === 'drive' && !onlyVisitor;
    const next = () => {
      advance(); // saved before acting: the action may navigate away
      if (step.type === 'goto') act(step, el);
      finish('next');
    };

    if (el) el.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
    ui.point(el, {
      narration: step.narration, position, total, mode, assist, visitorOnly: onlyVisitor,
      onStop: () => finish('pause'), onNext: next, onDrive: () => finish('drive'),
    });
    // shortcut: a page load drops the browser's permission to speak until the visitor clicks again, so a step after a
    // navigation may stay silent; fine for now, a server voice (plan "Later: Voice") would not have that limit.
    narrate?.(step.narration);

    // Visitor clicks: on the target they complete a click step; a click elsewhere is ignored and the step stays.
    // (If it navigates away, the next page can't find this step and the walkthrough ends with a message.)
    on(document, 'click', (e) => {
      if (!fromVisitor(e)) return;
      const target = e.target as Element;
      if (el && (el.contains(target) || target.closest?.('label')?.control === el) && step.type === 'click') next();
    });
    if (el && step.type === 'type') on(el, 'change', (e) => e.isTrusted && next());
    if (step.type === 'press') on(document, 'keydown', (e) => fromVisitor(e) && (e as KeyboardEvent).key === step.key && next());

    if (step.type === 'wait' || step.type === 'scroll') {
      next(); // the element showed up / is in view: nothing for the visitor to do
    } else if (driving) {
      // The visitor touching the page takes over: back to guide mode, with "Do it for me" there to hand it back.
      on(document, 'keydown', (e) => fromVisitor(e) && finish('guide'));
      on(document, 'mousedown', (e) => fromVisitor(e) && finish('guide'));
      // shortcut: a fixed short pause, not tied to reading or speaking the narration; lengthen it (or wait for the voice) if visitors can't follow.
      const pause = reducedMotion() ? 150 : DRIVE_PAUSE_MS;
      const timer = setTimeout(() => {
        advance();
        act(step, el);
        finish('next');
      }, pause);
      cleanups.push(() => clearTimeout(timer));
    }
  });
}
