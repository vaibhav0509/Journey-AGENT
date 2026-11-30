// Agents: folders (agents/<id>/agent.json, system.md, journeys/*.json) seed the store; the dashboard edits them there.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseJourney, type JourneyVersion } from '@journey-agent/step-format';

export interface Limits {
  maxMessageChars: number;
  maxTurns: number;
  requestsPerMinutePerIp: number;
  requestsPerMinutePerSession: number;
  dailyTokenCap: number;
}

export interface Agent {
  id: string;
  name: string;
  /** false = kill switch: the widget renders nothing and chat is refused. */
  enabled: boolean;
  /** The author's instructions from system.md. Platform rules are added in code and cannot be overridden by it. */
  systemMd: string;
  /** Hostnames allowed to embed the widget, e.g. "shop.example.com" or "localhost". */
  allowedDomains: string[];
  limits: Limits;
  appearance: Appearance;
  journeys: Map<string, JourneyVersion>;
}

/** How the widget looks; sent to it with the config, so a change needs no new snippet. JSON (snake_case) shape. */
export interface Appearance {
  color: string;
  /** popover: a chat window above the button; panel: full height along the side. */
  layout: 'popover' | 'panel';
  position: 'right' | 'left';
  launcher: 'icon' | 'pill';
  launcher_label: string;
  /** Shown once per visit next to the button; empty = none. */
  greeting: string;
  placeholder: string;
  /** Small text under the message box; empty = none. */
  footer: string;
  /** Paths where the chat button stays off: "/billing" that page, "/billing/*" everything under it. */
  hidden_pages: string[];
}

export const DEFAULT_APPEARANCE: Appearance = {
  color: '#3346d3', layout: 'popover', position: 'right', launcher: 'icon', launcher_label: 'Ask us',
  greeting: '', placeholder: 'Ask a question', footer: '', hidden_pages: [],
};

// Plan 5.2: these values are "to set"; the defaults only apply when agent.json leaves one out.
export const DEFAULT_LIMITS: Limits = {
  maxMessageChars: 1000,
  maxTurns: 30,
  requestsPerMinutePerIp: 30,
  requestsPerMinutePerSession: 10,
  dailyTokenCap: 200_000,
};

const MAX_SYSTEM_MD_CHARS = 20_000;
const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

export class AgentError extends Error {}

export async function loadAgents(dir: string): Promise<Map<string, Agent>> {
  const agents = new Map<string, Agent>();
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) agents.set(entry.name, await loadAgent(join(dir, entry.name), entry.name));
  }
  return agents;
}

async function loadAgent(dir: string, id: string): Promise<Agent> {
  const config = JSON.parse(await readFile(join(dir, 'agent.json'), 'utf8'));
  const agent = parseAgent(id, { ...config, system_md: await readFile(join(dir, 'system.md'), 'utf8') });
  const files = await readdir(join(dir, 'journeys')).catch(() => [] as string[]);
  for (const file of files.filter((f) => f.endsWith('.json'))) {
    let journey: JourneyVersion;
    try {
      journey = parseJourney(JSON.parse(await readFile(join(dir, 'journeys', file), 'utf8')));
    } catch (error) {
      throw new AgentError(`agent "${id}": journeys/${file}: ${(error as Error).message}`);
    }
    if (`${journey.journey_id}.json` !== file) throw new AgentError(`agent "${id}": journeys/${file}: journey_id must match the file name`);
    agent.journeys.set(journey.journey_id, journey);
  }
  return agent;
}

/** Agent settings as JSON (agent.json fields + system_md), untrusted: from files or the dashboard. Journeys start empty. */
export function parseAgent(id: string, config: Record<string, any>): Agent {
  const fail = (msg: string): never => {
    throw new AgentError(`agent "${id}": ${msg}`);
  };
  if (!ID.test(id)) fail('id must be lowercase letters, digits and dashes');
  const systemMd = typeof config.system_md === 'string' ? config.system_md.trim() : '';
  if (!systemMd) fail('system.md is empty');
  if (systemMd.length > MAX_SYSTEM_MD_CHARS) fail(`system.md is longer than ${MAX_SYSTEM_MD_CHARS} characters`);
  if (typeof config.name !== 'string' || !config.name.trim()) fail('agent.json: name is required');
  if (typeof config.enabled !== 'boolean') fail('agent.json: enabled must be true or false');
  const domains = config.allowed_domains;
  if (!Array.isArray(domains) || !domains.length || !domains.every((d) => typeof d === 'string' && /^[a-z0-9.-]+$/i.test(d))) {
    fail('agent.json: allowed_domains must be a non-empty list of hostnames');
  }
  const limits = { ...DEFAULT_LIMITS };
  const raw = config.limits ?? {};
  for (const [key, json] of [
    ['maxMessageChars', 'max_message_chars'], ['maxTurns', 'max_turns'],
    ['requestsPerMinutePerIp', 'requests_per_minute_per_ip'], ['requestsPerMinutePerSession', 'requests_per_minute_per_session'],
    ['dailyTokenCap', 'daily_token_cap'],
  ] as const) {
    if (raw[json] === undefined) continue;
    if (!Number.isInteger(raw[json]) || raw[json] <= 0) fail(`agent.json: limits.${json} must be a positive whole number`);
    limits[key] = raw[json];
  }
  const appearance = parseAppearance(config.appearance ?? {}, fail);
  return { id, name: config.name.trim(), enabled: config.enabled, systemMd, allowedDomains: domains, limits, appearance, journeys: new Map() };
}

function parseAppearance(raw: Record<string, any>, fail: (msg: string) => never): Appearance {
  const a = { ...DEFAULT_APPEARANCE };
  const text = (key: 'launcher_label' | 'greeting' | 'placeholder' | 'footer', max: number, required = false) => {
    if (raw[key] === undefined) return;
    if (typeof raw[key] !== 'string' || raw[key].trim().length > max || (required && !raw[key].trim())) fail(`appearance.${key} must be ${required ? '1' : '0'} to ${max} characters`);
    a[key] = raw[key].trim();
  };
  const choice = <K extends 'layout' | 'position' | 'launcher'>(key: K, options: Appearance[K][]) => {
    if (raw[key] === undefined) return;
    if (!options.includes(raw[key])) fail(`appearance.${key} must be one of ${options.join(', ')}`);
    a[key] = raw[key];
  };
  if (raw.color !== undefined) {
    if (typeof raw.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(raw.color)) fail('appearance.color must be a hex colour like #3346d3');
    a.color = raw.color.toLowerCase();
  }
  choice('layout', ['popover', 'panel']);
  choice('position', ['right', 'left']);
  choice('launcher', ['icon', 'pill']);
  text('launcher_label', 30, true);
  text('greeting', 200);
  text('placeholder', 80, true);
  text('footer', 120);
  if (raw.hidden_pages !== undefined) {
    const pages = raw.hidden_pages;
    if (!Array.isArray(pages) || pages.length > 50 || !pages.every((p) => typeof p === 'string' && /^\/[^\s]{0,199}$/.test(p))) {
      fail('appearance.hidden_pages must be up to 50 paths starting with /');
    }
    a.hidden_pages = pages;
  }
  return a;
}

/** The agent's settings in the agent.json shape (snake_case), for the store and the dashboard. */
export function agentSettings(agent: Agent) {
  const l = agent.limits;
  return {
    name: agent.name,
    enabled: agent.enabled,
    allowed_domains: agent.allowedDomains,
    system_md: agent.systemMd,
    limits: {
      max_message_chars: l.maxMessageChars, max_turns: l.maxTurns, requests_per_minute_per_ip: l.requestsPerMinutePerIp,
      requests_per_minute_per_session: l.requestsPerMinutePerSession, daily_token_cap: l.dailyTokenCap,
    },
    appearance: agent.appearance,
  };
}

/** True when the page's Origin header belongs to one of the agent's allowed hostnames. */
export function originAllowed(agent: Agent, origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    const { hostname, protocol } = new URL(origin);
    return /^https?:$/.test(protocol) && agent.allowedDomains.includes(hostname);
  } catch {
    return false;
  }
}
