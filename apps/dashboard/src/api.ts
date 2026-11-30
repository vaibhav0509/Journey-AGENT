// The dashboard's only way to the server: /admin/v1 with the admin token. Shapes mirror apps/server (agentSettings, agentDetail).
import type { JourneyVersion, Step } from '@journey-agent/step-format';

export interface Limits {
  max_message_chars: number;
  max_turns: number;
  requests_per_minute_per_ip: number;
  requests_per_minute_per_session: number;
  daily_token_cap: number;
}

/** How the widget looks (apps/server/src/agents.ts Appearance). */
export interface Appearance {
  color: string;
  layout: 'popover' | 'panel';
  position: 'right' | 'left';
  launcher: 'icon' | 'pill' | 'orb';
  launcher_label: string;
  greeting: string;
  placeholder: string;
  footer: string;
  hidden_pages: string[];
  title: string;
  subtitle: string;
  waiting: string[];
}

/** What the chat says first (apps/server/src/agents.ts Conversation). */
export interface Conversation {
  starters: string[];
  suggestions: string[];
  pages: { path: string; starters: string[]; suggestions: string[] }[];
  checklist: { title: string; items: { label: string; journey_id: string }[] };
}

/** What the agent may offer (apps/server/src/agents.ts Capabilities). */
export interface Capabilities {
  off_journeys: string[];
  this_page_only: boolean;
  default_mode: 'guide' | 'drive';
}

export interface AgentSettings {
  name: string;
  enabled: boolean;
  allowed_domains: string[];
  system_md: string;
  limits: Limits;
  appearance: Appearance;
  conversation: Conversation;
  capabilities: Capabilities;
}

/** One stored chat (apps/server/src/store.ts ChatSummary). Turns are the model messages of each exchange. */
export interface ChatRecord {
  id: string;
  origin: string;
  createdAt: number;
  expiresAt: number;
  turns: { role: 'user' | 'assistant' | 'tool' | 'system'; content: string | null; tool_calls?: { function: { arguments: string } }[] }[][];
  progress: Record<string, { status: 'started' | 'step' | 'done' | 'stopped' | 'failed'; step: number; total: number; at: number }>;
}

export interface AgentSummary {
  id: string;
  name: string;
  enabled: boolean;
  allowed_domains: string[];
  journeys: number;
}

export interface AgentDetail extends AgentSettings {
  id: string;
  journeys: JourneyVersion[];
}

const TOKEN_KEY = 'journey-agent-admin-token';

// sessionStorage: the token is gone when the tab closes. Access can throw in locked-down browsers.
export const token = {
  get: () => {
    try {
      return sessionStorage.getItem(TOKEN_KEY) ?? '';
    } catch {
      return '';
    }
  },
  set: (value: string) => {
    try {
      if (value) sessionStorage.setItem(TOKEN_KEY, value);
      else sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      // the token then lives only until reload
    }
  },
};

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function call<T>(method: string, path: string, body?: unknown, auth = token.get()): Promise<T> {
  const res = await fetch(`/admin/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${auth}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? `Request failed (${res.status})`);
  return data as T;
}

const enc = encodeURIComponent;

export interface StepResult {
  id: string;
  ok: boolean;
  matched: string;
  note?: string;
}

export type SandboxEvent =
  | { type: 'frame'; data: string }
  | { type: 'url'; url: string }
  | { type: 'steps'; steps: Step[]; paused: boolean; not_unique: string[] }
  | { type: 'state'; state: 'starting' | 'recording' | 'replaying' | 'closed'; reason?: string };

/** A masked step screenshot of the sandbox viewport (1280×800) and where the step's element was. */
export interface Shot {
  image: string;
  box: { x: number; y: number; width: number; height: number } | null;
}

export interface ReplayResult {
  results: StepResult[];
  passed: boolean;
  /** By step id. */
  shots: Record<string, Shot>;
}

export type SandboxInput =
  | { type: 'move' | 'click'; x: number; y: number }
  | { type: 'wheel'; dx: number; dy: number }
  | { type: 'key'; key: string }
  | { type: 'text'; text: string }
  | { type: 'back' | 'reload' };

/** Same events the widget gets from /v1/chat/message (apps/server/src/chat.ts ServerEvent). */
export type ChatEvent =
  | { type: 'text'; text: string }
  | { type: 'offer'; journey_id: string; title: string; steps: number }
  | { type: 'error'; message: string }
  | { type: 'done' };

export interface ChatLine {
  role: 'user' | 'assistant';
  text: string;
}

/** Reads the sandbox's server-sent events with fetch (EventSource can't send the token). Resolves when the stream ends. */
async function sandboxEvents(id: string, onEvent: (e: SandboxEvent) => void, signal: AbortSignal) {
  const res = await fetch(`/admin/v1/sandbox/${enc(id)}/events`, { headers: { authorization: `Bearer ${token.get()}` }, signal });
  if (!res.ok || !res.body) throw new ApiError(res.status, 'The recording stream could not open');
  return readEvents(res.body, onEvent);
}

/** One test-chat message; events stream in as the model replies. */
async function testChat(agentId: string, history: ChatLine[], text: string, onEvent: (e: ChatEvent) => void, signal: AbortSignal) {
  const res = await fetch(`/admin/v1/agents/${enc(agentId)}/chat`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token.get()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ history, text }),
    signal,
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, (data as { error?: string }).error ?? `Request failed (${res.status})`);
  }
  return readEvents(res.body, onEvent);
}

async function readEvents<E>(body: ReadableStream<Uint8Array>, onEvent: (e: E) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (line.startsWith('data: ')) onEvent(JSON.parse(line.slice(6)));
    }
  }
}

export const api = {
  check: (auth: string) => call<AgentSummary[]>('GET', '/agents', undefined, auth),
  agents: () => call<AgentSummary[]>('GET', '/agents'),
  agent: (id: string) => call<AgentDetail>('GET', `/agents/${enc(id)}`),
  /** Limits left out get the server's defaults. */
  saveAgent: (id: string, settings: Omit<AgentSettings, 'limits' | 'appearance' | 'conversation' | 'capabilities'> & Partial<Pick<AgentSettings, 'appearance' | 'conversation' | 'capabilities'>> & { limits: Partial<Limits> }) => call<AgentDetail>('PUT', `/agents/${enc(id)}`, settings),
  chats: (agentId: string) => call<ChatRecord[]>('GET', `/agents/${enc(agentId)}/chats`),
  saveJourney: (agentId: string, journey: JourneyVersion) => call<JourneyVersion>('PUT', `/agents/${enc(agentId)}/journeys/${enc(journey.journey_id)}`, journey),
  screenshots: (agentId: string, journeyId: string) => call<Record<string, Shot>>('GET', `/agents/${enc(agentId)}/journeys/${enc(journeyId)}/screenshots`),
  startSandbox: (body: { agent_id: string; journey_id: string; start_url: string }) =>
    call<{ id: string; viewport: { width: number; height: number } }>('POST', '/sandbox', body),
  sandboxEvents,
  testChat,
  sandboxInput: (id: string, input: SandboxInput) => call<void>('POST', `/sandbox/${enc(id)}/input`, input),
  sandboxMode: (id: string, record: boolean) => call<{ ok: true }>('POST', `/sandbox/${enc(id)}/mode`, { record }),
  /** Plays the draft in the sandbox; a pass lets the server save these steps. */
  replaySandbox: (id: string, journey: JourneyVersion) => call<ReplayResult>('POST', `/sandbox/${enc(id)}/replay`, { journey }),
  closeSandbox: (id: string) => call<void>('DELETE', `/sandbox/${enc(id)}`),
  deleteJourney: (agentId: string, journeyId: string) => call<void>('DELETE', `/agents/${enc(agentId)}/journeys/${enc(journeyId)}`),
};
