// Public API for the widget (plan 5.2). No login: every request is treated as hostile.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { LlmConfig } from '@journey-agent/llm';
import { originAllowed, type Agent } from './agents.ts';
import { runTurn, type ServerEvent, type Turn } from './chat.ts';

const SESSION_IDLE_MS = 30 * 60_000;
const MAX_BODY_BYTES = 16 * 1024;
const WIDGET_REQUESTS_PER_MINUTE = 60;
const MAX_SESSIONS = 10_000; // shortcut: in-memory sessions and counters, one server instance; move to Postgres/Redis (plan section 8, #10)

export const CAP_TEXT = 'The assistant is not available right now. Please try again later.';
export const TURN_LIMIT_TEXT = 'This chat has reached its length limit. Reload the page to start a new one.';
export const ERROR_TEXT = 'Sorry, something went wrong. Please try again.';

interface Session {
  agentId: string;
  origin: string;
  expiresAt: number;
  turns: Turn[];
  busy: boolean;
}

export interface AppOptions {
  agents: Map<string, Agent>;
  llm: LlmConfig;
  log?: (entry: Record<string, unknown>) => void;
  now?: () => number;
  /** The built widget file, served at /widget.js so one host serves both. */
  widgetJs?: string;
  /** Behind a proxy that overwrites X-Real-IP (Railway does); never set it when clients reach the server directly, or they can fake their IP. */
  trustProxy?: boolean;
}

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function createApp({ agents, llm, log = (e) => console.log(JSON.stringify(e)), now = Date.now, widgetJs, trustProxy = false }: AppOptions): Server {
  const sessions = new Map<string, Session>();
  const windows = new Map<string, { count: number; resetAt: number }>();
  const dailyTokens = new Map<string, { day: string; tokens: number }>();

  /** Fixed one-minute windows per key. */
  const allow = (key: string, max: number) => {
    const t = now();
    const w = windows.get(key);
    if (!w || w.resetAt <= t) {
      windows.set(key, { count: 1, resetAt: t + 60_000 });
      if (windows.size > 50_000) for (const [k, v] of windows) if (v.resetAt <= t) windows.delete(k);
      return true;
    }
    return ++w.count <= max;
  };
  const today = () => new Date(now()).toISOString().slice(0, 10);
  const tokensUsed = (agentId: string) => {
    const d = dailyTokens.get(agentId);
    return d && d.day === today() ? d.tokens : 0;
  };

  const route = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://api');
    const origin = req.headers.origin;
    const realIp = req.headers['x-real-ip'];
    const ip = (trustProxy && typeof realIp === 'string' && realIp) || req.socket.remoteAddress || 'unknown';

    if (req.method === 'OPTIONS') {
      // Preflight can't name the agent; the real request checks the origin against it.
      res.writeHead(204, {
        ...(origin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {}),
        'access-control-allow-methods': 'GET, POST',
        'access-control-allow-headers': 'content-type, authorization',
        'access-control-max-age': '600',
      });
      return res.end();
    }
    if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true });
    if (req.method === 'GET' && url.pathname === '/widget.js' && widgetJs) {
      // Loaded by a script tag, so there is no origin to check; the per-IP limit still applies.
      if (!allow(`ip:${ip}:widget`, WIDGET_REQUESTS_PER_MINUTE)) throw new HttpError(429, 'Too many requests');
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=300' });
      return res.end(widgetJs);
    }

    const agentPath = /^\/v1\/agents\/([^/]+)\/(config|journeys\/([^/]+))$/.exec(url.pathname);
    if (req.method === 'GET' && agentPath) {
      const agent = agents.get(decodeURIComponent(agentPath[1]));
      if (!agent) throw new HttpError(404, 'Unknown agent');
      if (!allow(`ip:${ip}`, agent.limits.requestsPerMinutePerIp * 4)) throw new HttpError(429, 'Too many requests');
      cors(res, agent, origin);
      if (agentPath[2] === 'config') return json(res, 200, { enabled: agent.enabled, name: agent.name }, 'max-age=30');
      const journey = agent.enabled ? agent.journeys.get(decodeURIComponent(agentPath[3])) : undefined;
      if (!journey) throw new HttpError(404, 'Unknown journey');
      return json(res, 200, journey, 'max-age=60');
    }

    if (req.method === 'POST' && url.pathname === '/v1/chat/start') {
      const body = await readJson(req);
      const agent = typeof body.agent_id === 'string' ? agents.get(body.agent_id) : undefined;
      if (!agent) throw new HttpError(404, 'Unknown agent');
      // Origin stops other websites in a browser, not scripts; the limits below are the real protection (plan 5.2).
      if (!originAllowed(agent, origin)) throw new HttpError(403, 'This website is not allowed to use this agent');
      cors(res, agent, origin);
      if (!agent.enabled) throw new HttpError(403, 'This agent is disabled');
      if (!allow(`ip:${ip}`, agent.limits.requestsPerMinutePerIp)) throw new HttpError(429, 'Too many requests');
      pruneSessions();
      if (sessions.size >= MAX_SESSIONS) throw new HttpError(503, 'Too many chats right now');
      const token = randomBytes(32).toString('base64url');
      sessions.set(token, { agentId: agent.id, origin: origin!, expiresAt: now() + SESSION_IDLE_MS, turns: [], busy: false });
      return json(res, 200, { session_token: token, expires_in: SESSION_IDLE_MS / 1000 });
    }

    if (req.method === 'POST' && url.pathname === '/v1/chat/message') {
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
      const session = token ? sessions.get(token) : undefined;
      if (!session || session.expiresAt <= now()) throw new HttpError(401, 'Chat session expired; start a new one');
      const agent = agents.get(session.agentId)!;
      if (origin !== session.origin) throw new HttpError(403, 'Wrong origin for this session');
      cors(res, agent, origin);
      if (!agent.enabled) throw new HttpError(403, 'This agent is disabled');
      if (!allow(`ip:${ip}`, agent.limits.requestsPerMinutePerIp) || !allow(`session:${token}`, agent.limits.requestsPerMinutePerSession)) {
        throw new HttpError(429, 'Too many messages; wait a moment');
      }
      const body = await readJson(req);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > agent.limits.maxMessageChars) {
        throw new HttpError(400, `Message must be 1 to ${agent.limits.maxMessageChars} characters`);
      }
      if (session.busy) throw new HttpError(409, 'Wait for the current reply to finish');
      session.expiresAt = now() + SESSION_IDLE_MS;

      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      const send = (e: ServerEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`);
      const finish = (message?: string) => {
        if (message) send({ type: 'text', text: message });
        send({ type: 'done' });
        res.end();
      };
      if (session.turns.length >= agent.limits.maxTurns) return finish(TURN_LIMIT_TEXT);
      if (tokensUsed(agent.id) >= agent.limits.dailyTokenCap) {
        log({ level: 'alert', event: 'daily_token_cap', agent: agent.id, tokens: tokensUsed(agent.id) });
        return finish(CAP_TEXT);
      }

      const abort = new AbortController();
      res.on('close', () => abort.abort()); // visitor left: stop paying for the reply
      session.busy = true;
      const started = now();
      try {
        const result = await runTurn(llm, agent, session.turns, text, send, abort.signal);
        session.turns.push(result.turn);
        const tokens = (result.usage?.inputTokens ?? 0) + (result.usage?.outputTokens ?? 0);
        dailyTokens.set(agent.id, { day: today(), tokens: tokensUsed(agent.id) + tokens });
        log({ event: 'message', agent: agent.id, model: result.model, tokens_in: result.usage?.inputTokens, tokens_out: result.usage?.outputTokens, ms: now() - started });
        finish();
      } catch (error) {
        if (!abort.signal.aborted) {
          log({ level: 'error', event: 'llm_error', agent: agent.id, error: (error as Error).message });
          send({ type: 'error', message: ERROR_TEXT });
        }
        finish();
      } finally {
        session.busy = false;
      }
      return;
    }

    throw new HttpError(404, 'Not found');
  };

  const pruneSessions = () => {
    const t = now();
    for (const [k, s] of sessions) if (s.expiresAt <= t && !s.busy) sessions.delete(k);
  };

  return createServer((req, res) => {
    route(req, res).catch((error) => {
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) log({ level: 'error', event: 'unhandled', error: String(error) });
      if (res.headersSent) return res.end();
      json(res, status, { error: status === 500 ? 'Internal error' : (error as Error).message });
    });
  });
}

function cors(res: ServerResponse, agent: Agent, origin: string | undefined) {
  if (origin && originAllowed(agent, origin)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'Origin');
  }
}

function json(res: ServerResponse, status: number, body: unknown, cache = 'no-store') {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': cache }).end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Request too large');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) return body;
  } catch {
    // fall through
  }
  throw new HttpError(400, 'Body must be a JSON object');
}
