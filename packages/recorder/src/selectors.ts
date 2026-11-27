// Runs in the recorded page. Chooses how a step finds its element again (plan 5.4 "How a step is recorded").
// Uses the widget's own query(), so every selector saved here is one the widget can play.
import { nameOf, norm, query, roleOf } from '@journey-agent/widget/finder';

const MAX_FALLBACKS = 3;
const quote = (v: string) => v.replace(/["\\]/g, '\\$&');

/** The element a click is really about: the button or link around an icon or span. */
export function actionable(target: Element): Element {
  return target.closest('a[href],button,input,select,textarea,label,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=option]') ?? target;
}

// Ids that frameworks generate change between builds; don't rely on them.
const generatedId = (id: string) => !/^[A-Za-z][\w-]*$/.test(id) || /\d{3,}|^(radix|headlessui|react|mui|ember|ext-gen)|^:r/i.test(id);

function cssPath(el: Element): string {
  const parts: string[] = [];
  for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) {
    if (node.id && !generatedId(node.id)) {
      parts.unshift(`#${CSS.escape(node.id)}`);
      break;
    }
    const tag = node.tagName.toLowerCase();
    const same = node.parentElement ? [...node.parentElement.children].filter((c) => c.tagName === node!.tagName) : [];
    parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag);
  }
  return parts.join(' > ');
}

/** Candidate selectors, best first: test id, id, role + name, visible text, link target, CSS path. */
function candidates(el: Element): string[] {
  const list: string[] = [];
  for (const attr of ['data-testid', 'data-test', 'data-cy']) {
    const v = el.getAttribute(attr);
    if (v) list.push(`[${attr}="${quote(v)}"]`);
  }
  if (el.id && !generatedId(el.id)) list.push(`#${CSS.escape(el.id)}`);
  const role = roleOf(el);
  const name = nameOf(el);
  if (role && name && name.length <= 80) list.push(`role=${role}[name="${name}"]`);
  const text = norm(el.textContent);
  if (text && text.length <= 60) list.push(`text="${text}"`);
  const href = el.getAttribute('href');
  if (el instanceof HTMLAnchorElement && href && href.length <= 200) list.push(`a[href="${quote(href)}"]`);
  list.push(cssPath(el));
  return list;
}

export interface Selection {
  selector: string;
  fallbacks: string[];
  /** False when no selector matches only this element; the author should check the step. */
  unique: boolean;
}

/** Keeps only selectors that match exactly this element on the page right now. */
export function selectorsFor(el: Element): Selection {
  const unique = [...new Set(candidates(el))].filter((s) => {
    const matches = query(s);
    return matches.length === 1 && matches[0] === el;
  });
  if (!unique.length) return { selector: cssPath(el), fallbacks: [], unique: false };
  return { selector: unique[0], fallbacks: unique.slice(1, 1 + MAX_FALLBACKS), unique: true };
}

/** Pre-flags steps that send, delete, pay or publish; the author confirms (plan 5.4). */
export function looksDestructive(label: string): boolean {
  return /\b(send|delete|remove|pay|purchase|buy|checkout|publish|confirm|reset|submit|unsubscribe|cancel)\b/i.test(label);
}

/** Ids and long tokens in the path become wildcards, so the step matches other records too. */
export function urlPattern(pathname: string): string {
  const pattern = pathname
    .split('/')
    .map((seg) => (/^\d+$|^[0-9a-f-]{16,}$|^[\w-]{24,}$/i.test(seg) ? '*' : seg))
    .join('/');
  return pattern || '/';
}

/** Never record these: passwords and payment fields (plan 5.4). */
export function isSensitive(el: Element): boolean {
  const autocomplete = el.getAttribute('autocomplete') ?? '';
  return (el instanceof HTMLInputElement && el.type === 'password') || /^cc-|password/.test(autocomplete);
}

export function labelOf(el: Element): string {
  return nameOf(el) || norm(el.textContent).slice(0, 60) || el.getAttribute('placeholder') || el.tagName.toLowerCase();
}
