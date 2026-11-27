import { matchUrlPattern, type Step } from '@journey-agent/step-format';

export const HOST_TAG = 'journey-agent-root';

// shortcut: covers native HTML roles the demo site uses; extend (or use an ARIA library) when recordings target others.
const TAG_ROLES: Record<string, string> = {
  BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox',
  H1: 'heading', H2: 'heading', H3: 'heading', H4: 'heading', H5: 'heading', H6: 'heading',
};

export function roleOf(el: Element): string | null {
  const explicit = el.getAttribute('role');
  if (explicit) return explicit.trim().split(/\s+/)[0];
  if (el instanceof HTMLAnchorElement) return el.hasAttribute('href') ? 'link' : null;
  if (el instanceof HTMLInputElement) {
    if (['button', 'submit', 'reset'].includes(el.type)) return 'button';
    if (el.type === 'checkbox' || el.type === 'radio') return el.type;
    return 'textbox';
  }
  return TAG_ROLES[el.tagName] ?? null;
}

export const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

export function nameOf(el: Element): string {
  const label = el.getAttribute('aria-label');
  if (label) return norm(label);
  const ids = el.getAttribute('aria-labelledby');
  if (ids) return norm(ids.split(/\s+/).map((id) => document.getElementById(id)?.textContent).join(' '));
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    if (el.labels?.length) return norm(el.labels[0].textContent);
    if (el instanceof HTMLInputElement && ['button', 'submit', 'reset'].includes(el.type)) return norm(el.value);
    return '';
  }
  return norm(el.textContent);
}

/** All elements matching a recorded selector: CSS, `role=x[name="y"]` or `text="y"`. */
export function query(selector: string): Element[] {
  const role = /^role=([\w-]+)(?:\[name="(.*)"\])?$/.exec(selector);
  if (role) {
    return [...document.querySelectorAll('body *')].filter(
      (el) => roleOf(el) === role[1] && (role[2] === undefined || nameOf(el) === role[2]),
    );
  }
  const text = /^text="(.*)"$/.exec(selector);
  if (text) {
    const all = [...document.querySelectorAll('body *')].filter((el) => norm(el.textContent) === text[1]);
    return all.filter((el) => !all.some((other) => other !== el && el.contains(other))); // innermost only
  }
  try {
    return [...document.querySelectorAll(selector)];
  } catch {
    return []; // invalid CSS in a recording counts as "not found"
  }
}

/** Visible, enabled and not covered by something else. */
function usable(el: Element): boolean {
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return false;
  if (getComputedStyle(el).visibility === 'hidden') return false;
  if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') return false;
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return true; // off screen: we scroll to it before pointing
  const hit = document.elementFromPoint(x, y);
  return !hit || hit.tagName === HOST_TAG.toUpperCase() || el === hit || el.contains(hit) || hit.contains(el);
}

/**
 * Waits for the step's page and element, trying the main selector then each fallback.
 * Polling also covers SPA route changes: no history patching needed.
 * shortcut: the recorded fingerprint is not used yet; add fingerprint matching when the recorder stores one (plan 5.4).
 */
export async function findStep(step: Step, signal: AbortSignal): Promise<{ el: Element; selector: string } | null> {
  const deadline = Date.now() + step.timeout_ms;
  for (;;) {
    if (signal.aborted) return null;
    if (matchUrlPattern(step.url_pattern, location.pathname)) {
      for (const selector of [step.selector, ...step.fallback_selectors]) {
        const el = query(selector).find(usable);
        if (el) return { el, selector };
      }
    }
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
