// The journey format shared by the recorder (writes it) and the widget (plays it). Plan section 6.

export const STEP_TYPES = ['click', 'type', 'press', 'hover', 'highlight', 'goto', 'scroll', 'wait'] as const;
export type StepType = (typeof STEP_TYPES)[number];

export type ValueSource = { kind: 'none' } | { kind: 'static'; value: string } | { kind: 'ask_visitor' };

export interface Step {
  id: string;
  type: StepType;
  /** Empty for `goto`. Supports CSS, `role=button[name="..."]` and `text="..."`. */
  selector: string;
  fallback_selectors: string[];
  /** Matched against `location.pathname`; `*` is a wildcard. */
  url_pattern: string;
  narration: string;
  on_fail: 'continue' | 'stop';
  /** Destructive steps (send, delete, pay, publish) are never performed by the widget. */
  destructive: boolean;
  value_source: ValueSource;
  timeout_ms: number;
  /** `press` only. */
  key?: string;
  /** `goto` only: a same-site path or an http(s) URL. */
  url?: string;
}

export interface JourneyVersion {
  journey_id: string;
  version: number;
  title: string;
  description: string;
  intents: string[];
  locale: string;
  /** Page the recording started on; replay opens it first. The widget goes there first when a walkthrough is started on a page that is not its first step's page. */
  start_url?: string;
  /** What the widget clicks to get to `start_url` when a walkthrough starts on another page (a selector, e.g. the sidebar's Home). Without it, or if it isn't found, the widget loads `start_url`'s path. */
  start_click?: string;
  steps: Step[];
}

export const DEFAULT_TIMEOUT_MS = 8000;
const MAX_TIMEOUT_MS = 60_000;

export class JourneyError extends Error {}

/** Validates untrusted journey JSON (from the network or storage). Throws JourneyError naming the bad field. */
export function parseJourney(data: unknown): JourneyVersion {
  const j = obj(data, 'journey');
  const steps = arr(j.steps, 'steps').map((s, i) => parseStep(s, `steps[${i}]`));
  if (steps.length === 0) throw new JourneyError('steps: must not be empty');
  return {
    journey_id: str(j.journey_id, 'journey_id'),
    version: int(j.version, 'version', 1, Number.MAX_SAFE_INTEGER),
    title: str(j.title, 'title'),
    description: j.description === undefined ? '' : str(j.description, 'description', true),
    intents: j.intents === undefined ? [] : arr(j.intents, 'intents').map((v, i) => str(v, `intents[${i}]`)),
    locale: j.locale === undefined ? 'en' : str(j.locale, 'locale'),
    ...(j.start_url === undefined ? {} : { start_url: safeUrl(j.start_url, 'start_url') }),
    ...(j.start_click === undefined ? {} : { start_click: str(j.start_click, 'start_click') }),
    steps,
  };
}

/** A path ("/x", not "//host") or http(s) only: refuses javascript:, data: and protocol-relative URLs. */
function safeUrl(v: unknown, p: string): string {
  const url = str(v, p);
  if (!/^(\/(?![/\\])|https?:\/\/)/i.test(url)) throw new JourneyError(`${p}: must be a path or an http(s) URL`);
  return url;
}

function parseStep(data: unknown, p: string): Step {
  const s = obj(data, p);
  const type = oneOf(s.type, STEP_TYPES, `${p}.type`);
  if (typeof s.destructive !== 'boolean') throw new JourneyError(`${p}.destructive: must be true or false`);
  const step: Step = {
    id: str(s.id, `${p}.id`),
    type,
    selector: type === 'goto' ? '' : str(s.selector, `${p}.selector`),
    fallback_selectors:
      s.fallback_selectors === undefined
        ? []
        : arr(s.fallback_selectors, `${p}.fallback_selectors`).map((v, i) => str(v, `${p}.fallback_selectors[${i}]`)),
    url_pattern: s.url_pattern === undefined ? '*' : str(s.url_pattern, `${p}.url_pattern`),
    narration: str(s.narration, `${p}.narration`),
    on_fail: oneOf(s.on_fail ?? 'stop', ['continue', 'stop'] as const, `${p}.on_fail`),
    destructive: s.destructive,
    value_source: parseValueSource(s.value_source ?? { kind: 'none' }, `${p}.value_source`),
    timeout_ms: s.timeout_ms === undefined ? DEFAULT_TIMEOUT_MS : int(s.timeout_ms, `${p}.timeout_ms`, 0, MAX_TIMEOUT_MS),
  };
  if (type === 'press') step.key = str(s.key, `${p}.key`);
  if (type === 'goto') step.url = safeUrl(s.url, `${p}.url`);
  return step;
}

function parseValueSource(data: unknown, p: string): ValueSource {
  const v = obj(data, p);
  const kind = oneOf(v.kind, ['none', 'static', 'ask_visitor'] as const, `${p}.kind`);
  return kind === 'static' ? { kind, value: str(v.value, `${p}.value`, true) } : { kind };
}

export function matchUrlPattern(pattern: string, pathname: string): boolean {
  const escaped = pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${escaped.join('.*')}$`).test(pathname);
}

function obj(v: unknown, p: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new JourneyError(`${p}: must be an object`);
  return v as Record<string, unknown>;
}

function arr(v: unknown, p: string): unknown[] {
  if (!Array.isArray(v)) throw new JourneyError(`${p}: must be a list`);
  return v;
}

function str(v: unknown, p: string, allowEmpty = false): string {
  if (typeof v !== 'string' || (!allowEmpty && v.trim() === '')) throw new JourneyError(`${p}: must be a non-empty string`);
  return v;
}

function int(v: unknown, p: string, min: number, max: number): number {
  if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) throw new JourneyError(`${p}: must be a whole number from ${min} to ${max}`);
  return v as number;
}

function oneOf<T extends string>(v: unknown, options: readonly T[], p: string): T {
  if (!options.includes(v as T)) throw new JourneyError(`${p}: must be one of ${options.join(', ')}`);
  return v as T;
}
