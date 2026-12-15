// The dashboard's only way to the server: /api/auth to sign in (Better Auth, session cookie), then /admin/v1. Shapes mirror apps/server (agentSettings, agentDetail).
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
  launcher: 'icon' | 'pill' | 'typing' | 'bot' | 'orb' | 'flame' | 'storm' | 'nebula';
  launcher_motion: 'none' | 'float' | 'pulse' | 'wiggle';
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
  voice: boolean;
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

/** One knowledge source (apps/server/src/store.ts KnowledgeSource). */
export interface KnowledgeSource {
  id: string;
  title: string;
  kind: 'text' | 'file' | 'url';
  url: string | null;
  chars: number;
  chunks: number;
  model: string;
  createdAt: number;
}

export type NewKnowledge =
  | { kind: 'text'; title: string; text: string }
  | { kind: 'file'; name: string; data: string } // base64
  | { kind: 'url'; url: string };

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

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// Same origin, so the session cookie goes with every request; nothing secret lives in JavaScript.
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/admin/v1${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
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
  | { type: 'type'; text: string }
  | { type: 'back' | 'reload' };

/** Same events the widget gets from /v1/chat/message (apps/server/src/chat.ts ServerEvent). */
export type ChatEvent =
  | { type: 'text'; text: string }
  | { type: 'offer'; journey_id: string; title: string; steps: number }
  | { type: 'sources'; sources: { title: string; url: string | null }[] }
  | { type: 'error'; message: string }
  | { type: 'done' };

export interface ChatLine {
  role: 'user' | 'assistant';
  text: string;
}

/** Reads the sandbox's server-sent events with fetch. Resolves when the stream ends. */
async function sandboxEvents(id: string, onEvent: (e: SandboxEvent) => void, signal: AbortSignal) {
  const res = await fetch(`/admin/v1/sandbox/${enc(id)}/events`, { signal });
  if (!res.ok || !res.body) throw new ApiError(res.status, 'The recording stream could not open');
  return readEvents(res.body, onEvent);
}

/** One test-chat message; events stream in as the model replies. */
async function testChat(agentId: string, history: ChatLine[], text: string, onEvent: (e: ChatEvent) => void, signal: AbortSignal) {
  const res = await fetch(`/admin/v1/agents/${enc(agentId)}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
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
  me: () => call<{ name: string; email: string; unclaimed: number }>('GET', '/me'),
  authOptions: () => call<{ google: boolean }>('GET', '/auth'),
  claim: (adminToken: string) => call<{ claimed: string[] }>('POST', '/claim', { admin_token: adminToken }),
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
  knowledge: (agentId: string) => call<{ enabled: boolean; sources: KnowledgeSource[] }>('GET', `/agents/${enc(agentId)}/knowledge`),
  addKnowledge: (agentId: string, source: NewKnowledge) => call<KnowledgeSource>('POST', `/agents/${enc(agentId)}/knowledge`, source),
  deleteKnowledge: (agentId: string, id: string) => call<void>('DELETE', `/agents/${enc(agentId)}/knowledge/${enc(id)}`),
  deleteJourney: (agentId: string, journeyId: string) => call<void>('DELETE', `/agents/${enc(agentId)}/journeys/${enc(journeyId)}`),
};

/** Better Auth's endpoints (apps/server/src/auth.ts). Errors come back as `{ message }`. */
async function authCall(path: string, body: unknown) {
  const res = await fetch(`/api/auth${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { message?: string }).message ?? `Request failed (${res.status})`);
  return data as { url?: string };
}

export const login = {
  signIn: (email: string, password: string) => authCall('/sign-in/email', { email, password }),
  signUp: (name: string, email: string, password: string) => authCall('/sign-up/email', { name, email, password }),
  /** Sends the browser to Google; it comes back to the dashboard signed in. */
  google: async () => {
    const { url } = await authCall('/sign-in/social', { provider: 'google', callbackURL: '/dashboard', errorCallbackURL: '/dashboard?error=google' });
    if (url) location.assign(url);
  },
  signOut: () => authCall('/sign-out', {}),
};
