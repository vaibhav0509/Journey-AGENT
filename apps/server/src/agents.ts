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
  journeys: Map<string, JourneyVersion>;
}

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
  return { id, name: config.name.trim(), enabled: config.enabled, systemMd, allowedDomains: domains, limits, journeys: new Map() };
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
