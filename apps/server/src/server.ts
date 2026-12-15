// Public API for the widget (plan 5.2; no login: every request is treated as hostile), login (/api/auth) and the dashboard API (/admin/v1).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';
import { audioFormat, embed, LlmError, speak, transcribe, voiceEnabled, type LlmConfig } from '@journey-agent/llm';
import { JourneyError, parseJourney, type JourneyVersion } from '@journey-agent/step-format';
import { AgentError, agentSettings, originAllowed, parseAgent, type Agent } from './agents.ts';
import type { Auth } from './auth.ts';
import { runTurn, type ServerEvent, type Turn } from './chat.ts';
import { chunkText, fetchPage, fileText, KnowledgeError } from './knowledge.ts';
import { parseInput, replayKey, Sandbox, stepKey, VIEWPORT, type SandboxOptions } from './sandbox.ts';
import { memoryStore, type KnowledgeSource, type Passage, type Progress, type Store } from './store.ts';

const SESSION_IDLE_MS = 30 * 60_000;
const MAX_BODY_BYTES = 16 * 1024;
const EVENTS_PER_MINUTE = 60; // a step every second is already faster than any visitor
const PROGRESS = ['started', 'step', 'done', 'stopped', 'failed'];
const MONITOR_CHATS = 100; // shortcut: the newest 100 chats, no paging or filters yet
const MAX_ADMIN_BODY_BYTES = 256 * 1024; // system.md is up to 20,000 characters; journeys can be long
const ADMIN_REQUESTS_PER_MINUTE = 120;
const SANDBOX_INPUTS_PER_MINUTE = 3000; // mouse moves arrive about 20 a second
const JOURNEY_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const WIDGET_REQUESTS_PER_MINUTE = 60;
const MAX_KNOWLEDGE_BODY_BYTES = 8 * 1024 * 1024; // a 5 MB file, base64 in JSON
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_SOURCE_CHARS = 300_000; // about a 100-page document
const MAX_AGENT_CHUNKS = 2000; // search scans one agent's chunks (migration 006)
const KNOWLEDGE_ADDS_PER_MINUTE = 10; // each one pays for embeddings
const PASSAGES_PER_ANSWER = 5;
const MAX_AUDIO_BYTES = 1_000_000; // about a minute of speech as webm/opus; the widget stops recording after 20 seconds
const MAX_SPEAK_CHARS = 800; // a few sentences; longer replies are cut by the widget
const VOICE_PER_MINUTE = 20; // per chat: one question and one spoken reply every few seconds is already fast

export const CAP_TEXT = 'The assistant is not available right now. Please try again later.';
export const TURN_LIMIT_TEXT = 'This chat has reached its length limit. Reload the page to start a new one.';
export const ERROR_TEXT = 'Sorry, something went wrong. Please try again.';

export interface AppOptions {
  agents: Map<string, Agent>;
  llm: LlmConfig;
  log?: (entry: Record<string, unknown>) => void;
  now?: () => number;
  /** Sessions and token use; memory when omitted. */
  store?: Store;
  /** The built widget file, served at /widget.js so one host serves both. */
  widgetJs?: string;
  /** Login (auth.ts). Turns on /api/auth and /admin/v1 (the dashboard's API); both are off without it. */
  auth?: Auth;
  /** The old shared admin token. Its only use now: a signed-in user who knows it claims the agents nobody owns yet. */
  adminToken?: string;
  /** Built dashboard files by path ("index.html", "assets/…"), served under /dashboard/. */
  dashboard?: Map<string, Buffer>;
  /** Starts a sandbox browser; tests pass a fake. */
  startSandbox?: (options: SandboxOptions) => Promise<Sandbox>;
  /** Tests and local dev only: the sandbox may open localhost. Never in production. */
  sandboxAllowLocal?: boolean;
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

export function createApp({ agents, llm, log = (e) => console.log(JSON.stringify(e)), now = Date.now, store = memoryStore(now), widgetJs, auth, adminToken, dashboard, trustProxy = false, sandboxAllowLocal = false,
  startSandbox = async (o) => {
    const s = new Sandbox(o);
    await s.start().catch(async (error) => (await s.close(), Promise.reject(error)));
    return s;
  } }: AppOptions): Server {
  let sandbox: Sandbox | undefined; // one at a time: each is a whole browser
  // Compare digests so the check takes the same time whatever the guess (and works for any length).
  const adminDigest = adminToken ? createHash('sha256').update(adminToken).digest() : undefined;
  const isAdminToken = (given: unknown) =>
    !!adminDigest && typeof given === 'string' && timingSafeEqual(adminDigest, createHash('sha256').update(given).digest());
  const authHandler = auth && toNodeHandler(auth);
  const selfOrigin = auth && new URL(auth.options.baseURL as string).origin;
  // shortcut: rate-limit windows are per instance; fine for one replica, move to the store if you add more
  const windows = new Map<string, { count: number; resetAt: number }>();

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

  /** The agent's passages for a question; none when knowledge is off or empty. A failed search never stops the reply. */
  const findKnowledge = async (agent: Agent, question: string, signal: AbortSignal): Promise<Passage[]> => {
    const model = llm.embeddingModel;
    // shortcut: one small query per message to skip agents without knowledge; cache it if it shows up in latency
    if (!model || !(await store.listKnowledge(agent.id)).length) return [];
    try {
      const { vectors, tokens } = await embed(llm, [question], signal);
      await store.addTokens(agent.id, today(), tokens);
      return await store.searchKnowledge(agent.id, model, question, vectors[0], PASSAGES_PER_ANSWER);
    } catch (error) {
      if (!signal.aborted) log({ level: 'error', event: 'knowledge_search_error', agent: agent.id, error: (error as Error).message });
      return [];
    }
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

    if (req.method === 'GET' && dashboard && (url.pathname === '/dashboard' || url.pathname.startsWith('/dashboard/'))) {
      // Files come from a map built at startup, so no request path can reach the disk.
      const path = url.pathname.replace(/^\/dashboard\/?/, '');
      const file = dashboard.has(path) ? path : 'index.html';
      res.writeHead(200, {
        'content-type': CONTENT_TYPES[file.slice(file.lastIndexOf('.'))] ?? 'application/octet-stream',
        'cache-control': file.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        // Fonts come from Google Fonts, sandbox frames are data: images; everything else from this server only.
        // frame-ancestors 'self': the Design tab shows preview.html (the real widget) in a frame.
        'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'self'",
        'x-content-type-options': 'nosniff',
      });
      return res.end(dashboard.get(file));
    }

    if (url.pathname.startsWith('/api/auth/') && authHandler) {
      req.headers['x-real-ip'] = ip; // the only address Better Auth's login rate limit reads (auth.ts)
      return authHandler(req, res);
    }

    if (url.pathname.startsWith('/admin/v1/')) {
      if (!auth) throw new HttpError(404, 'Not found');
      const isInput = req.method === 'POST' && url.pathname.endsWith('/input');
      if (!allow(isInput ? `admin-input:${ip}` : `admin:${ip}`, isInput ? SANDBOX_INPUTS_PER_MINUTE : ADMIN_REQUESTS_PER_MINUTE)) throw new HttpError(429, 'Too many requests');
      // What the sign-in page offers; the only call that works without a session.
      if (req.method === 'GET' && url.pathname === '/admin/v1/auth') return json(res, 200, { google: !!auth.options.socialProviders?.google });
      // Cookies ride along on requests from any site; SameSite=Lax stops most, this stops the rest (browsers always send Origin on writes).
      if (req.method !== 'GET' && origin && origin !== selfOrigin) throw new HttpError(403, 'Requests must come from the dashboard');
      const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
      if (!session) throw new HttpError(401, 'Sign in first');
      // Made at sign-up (auth.ts); made here if that failed, so a user is never stuck without one.
      const workspace = (await store.workspaceOf(session.user.id)) ?? (await store.createWorkspace(session.user.id, `${session.user.name || session.user.email}'s workspace`));
      return admin(req, res, url.pathname.slice('/admin/v1'.length), { workspace, user: session.user });
    }

    const agentPath = /^\/v1\/agents\/([^/]+)\/(config|journeys\/([^/]+))$/.exec(url.pathname);
    if (req.method === 'GET' && agentPath) {
      const agent = agents.get(decodeURIComponent(agentPath[1]));
      if (!agent) throw new HttpError(404, 'Unknown agent');
      // Own counter: page loads must not use up the visitor's chat messages.
      if (!allow(`ip:${ip}:read`, agent.limits.requestsPerMinutePerIp * 4)) throw new HttpError(429, 'Too many requests');
      cors(res, agent, origin);
      if (agentPath[2] === 'config') {
        const { capabilities } = agent;
        // Checklist items whose walkthrough was deleted would only show an error, so they are left out.
        const items = agent.conversation.checklist.items.filter((i) => agent.journeys.has(i.journey_id));
        const conversation = { ...agent.conversation, checklist: { ...agent.conversation.checklist, items } };
        return json(res, 200, { enabled: agent.enabled, name: agent.name, appearance: agent.appearance, conversation, default_mode: capabilities.default_mode, server_voice: agent.conversation.voice && voiceEnabled(llm) }, 'max-age=30');
      }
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
      const token = randomBytes(32).toString('base64url');
      if (!(await store.createSession(token, { agentId: agent.id, origin: origin!, expiresAt: now() + SESSION_IDLE_MS, turns: [] }))) {
        throw new HttpError(503, 'Too many chats right now');
      }
      return json(res, 200, { session_token: token, expires_in: SESSION_IDLE_MS / 1000 });
    }

    if (req.method === 'POST' && url.pathname === '/v1/chat/message') {
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
      const session = token ? await store.getSession(token, now()) : undefined;
      if (!token || !session) expired(res, origin);
      const agent = agents.get(session.agentId)!;
      if (origin !== session.origin) throw new HttpError(403, 'Wrong origin for this session');
      cors(res, agent, origin);
      if (!agent.enabled) throw new HttpError(403, 'This agent is disabled');
      if (!allow(`ip:${ip}`, agent.limits.requestsPerMinutePerIp) || !allow(`session:${token}`, agent.limits.requestsPerMinutePerSession)) {
        throw new HttpError(429, 'Too many messages; wait a moment');
      }
      const body = await readJson(req);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      // The visitor's page, for "only this page's walkthroughs"; anything else is ignored.
      const path = typeof body.path === 'string' && /^\/\S{0,1999}$/.test(body.path) ? body.path : undefined;
      if (!text || text.length > agent.limits.maxMessageChars) {
        throw new HttpError(400, `Message must be 1 to ${agent.limits.maxMessageChars} characters`);
      }
      if (session.turns.length < agent.limits.maxTurns && !(await store.lockSession(token, now() + SESSION_IDLE_MS))) {
        throw new HttpError(409, 'Wait for the current reply to finish');
      }

      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      const send = (e: ServerEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`);
      const finish = (message?: string) => {
        if (message) send({ type: 'text', text: message });
        send({ type: 'done' });
        res.end();
      };
      if (session.turns.length >= agent.limits.maxTurns) return finish(TURN_LIMIT_TEXT);
      let turn: Turn | undefined;
      try {
        const used = await store.tokensUsed(agent.id, today());
        if (used >= agent.limits.dailyTokenCap) {
          log({ level: 'alert', event: 'daily_token_cap', agent: agent.id, tokens: used });
          return finish(CAP_TEXT);
        }
        const abort = new AbortController();
        res.on('close', () => abort.abort()); // visitor left: stop paying for the reply
        const started = now();
        try {
          const knowledge = await findKnowledge(agent, text, abort.signal);
          const result = await runTurn(llm, agent, session.turns, text, send, abort.signal, path, knowledge);
          turn = result.turn;
          await store.addTokens(agent.id, today(), (result.usage?.inputTokens ?? 0) + (result.usage?.outputTokens ?? 0));
          log({ event: 'message', agent: agent.id, model: result.model, tokens_in: result.usage?.inputTokens, tokens_out: result.usage?.outputTokens, ms: now() - started });
          finish();
        } catch (error) {
          if (!abort.signal.aborted) {
            log({ level: 'error', event: 'llm_error', agent: agent.id, error: (error as Error).message });
            send({ type: 'error', message: ERROR_TEXT });
          }
          finish();
        }
      } finally {
        await store.unlockSession(token, turn);
      }
      return;
    }

    // Voice (the visitor's own click starts it): audio comes here, never straight to the provider. Same session, origin and
    // limits as messages; what is said is never logged or stored. Counted against the agent's daily cap (shortcut: 1 unit
    // per KB of audio and per 4 characters spoken, not real prices, until the paid models are used).
    if (req.method === 'POST' && (url.pathname === '/v1/voice/transcribe' || url.pathname === '/v1/voice/speak')) {
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
      const session = token ? await store.getSession(token, now()) : undefined;
      if (!token || !session) expired(res, origin);
      const agent = agents.get(session.agentId)!;
      if (origin !== session.origin) throw new HttpError(403, 'Wrong origin for this session');
      cors(res, agent, origin);
      if (!agent.enabled) throw new HttpError(403, 'This agent is disabled');
      if (!agent.conversation.voice || !voiceEnabled(llm)) throw new HttpError(404, 'Voice is off for this agent');
      if (!allow(`ip:${ip}:voice`, agent.limits.requestsPerMinutePerIp * 2) || !allow(`voice:${token}`, VOICE_PER_MINUTE)) throw new HttpError(429, 'Too many requests; wait a moment');
      const abort = new AbortController();
      res.on('close', () => abort.abort());
      const started = now();
      const used = await store.tokensUsed(agent.id, today());
      if (used >= agent.limits.dailyTokenCap) {
        log({ level: 'alert', event: 'daily_token_cap', agent: agent.id, tokens: used });
        throw new HttpError(429, CAP_TEXT);
      }
      try {
        if (url.pathname === '/v1/voice/transcribe') {
          const format = audioFormat(req.headers['content-type']);
          if (!format) throw new HttpError(415, 'Send audio: webm, ogg, mp4, mp3 or wav');
          const audio = await readBytes(req, MAX_AUDIO_BYTES);
          if (!audio.length) throw new HttpError(400, 'No audio');
          const text = await transcribe(llm, audio, format, abort.signal);
          await store.addTokens(agent.id, today(), Math.ceil(audio.length / 1024));
          log({ event: 'voice_transcribe', agent: agent.id, bytes: audio.length, ms: now() - started });
          return json(res, 200, { text });
        }
        const text = (await readJson(req)).text;
        if (typeof text !== 'string' || !text.trim() || text.length > MAX_SPEAK_CHARS) throw new HttpError(400, `Text must be 1 to ${MAX_SPEAK_CHARS} characters`);
        const { audio, contentType } = await speak(llm, text, abort.signal);
        await store.addTokens(agent.id, today(), Math.ceil(text.length / 4));
        log({ event: 'voice_speak', agent: agent.id, chars: text.length, bytes: audio.length, ms: now() - started });
        res.writeHead(200, { 'content-type': contentType, 'content-length': audio.length, 'cache-control': 'no-store' });
        return res.end(audio);
      } catch (error) {
        if (!(error instanceof LlmError)) throw error;
        if (!abort.signal.aborted) log({ level: 'error', event: 'voice_error', agent: agent.id, error: error.message });
        // The provider's message can name models or limits; the visitor only needs to know to fall back to typing.
        throw new HttpError(error.status === 429 ? 429 : 502, 'Voice is not available right now');
      }
    }

    if (req.method === 'POST' && url.pathname === '/v1/chat/event') {
      // Walkthrough progress for the Monitor tab: same session, origin and limits as messages.
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
      const session = token ? await store.getSession(token, now()) : undefined;
      if (!token || !session) expired(res, origin);
      const agent = agents.get(session.agentId)!;
      if (origin !== session.origin) throw new HttpError(403, 'Wrong origin for this session');
      cors(res, agent, origin);
      if (!allow(`ip:${ip}:event`, agent.limits.requestsPerMinutePerIp * 4) || !allow(`event:${token}`, EVENTS_PER_MINUTE)) throw new HttpError(429, 'Too many requests');
      const body = await readJson(req, 1024);
      const journey = typeof body.journey_id === 'string' ? agent.journeys.get(body.journey_id) : undefined;
      const total = journey?.steps.length ?? 0;
      if (!journey || !PROGRESS.includes(body.status as never) || !Number.isInteger(body.step) || (body.step as number) < 0 || (body.step as number) > total) {
        throw new HttpError(400, 'Bad event');
      }
      await store.saveProgress(token, journey.journey_id, { status: body.status as Progress['status'], step: body.step as number, total, at: now() });
      res.writeHead(204).end();
      return;
    }

    throw new HttpError(404, 'Not found');
  };

  const agentDetail = (a: Agent) => ({ id: a.id, ...agentSettings(a), journeys: [...a.journeys.values()] });

  const saveJourney = async (agent: Agent, journey: JourneyVersion) => {
    const previous = agent.journeys.get(journey.journey_id);
    // New or changed steps (what replay depends on) need a passing replay of exactly these steps in the sandbox (plan 5.4 step 4).
    const changed = !previous || replayKey(previous) !== replayKey(journey);
    const replayed = changed && sandbox?.options.agentId === agent.id && sandbox.options.journeyId === journey.journey_id && sandbox.passed?.key === replayKey(journey) ? sandbox.passed : undefined;
    if (changed && !replayed) throw new HttpError(409, 'Test the walkthrough in the browser first: new or changed steps must replay cleanly before they go live.');
    // A new version on every save: visitors mid-walkthrough stay on the version they started (plan 5.3 resume rule).
    journey.version = Math.max(journey.version, (previous?.version ?? 0) + 1);
    await store.saveJourney(agent.id, journey);
    if (replayed) await store.saveScreenshots(agent.id, journey.journey_id, Object.fromEntries(journey.steps.map((s) => [stepKey(s), replayed.shots[stepKey(s)]]).filter(([, v]) => v)));
    agent.journeys.set(journey.journey_id, journey);
    log({ event: 'admin_save_journey', agent: agent.id, journey: journey.journey_id });
    return journey;
  };

  /** The agent if this workspace owns it. Others' agents look the same as missing ones (plan 5.2: ownership on every access). */
  const owned = (id: string | undefined, workspace: string) => {
    const agent = id === undefined ? undefined : agents.get(id);
    return agent?.workspaceId === workspace ? agent : undefined;
  };

  const sandboxRoute = async (req: IncomingMessage, res: ServerResponse, path: string, workspace: string) => {
    if (path === '/sandbox' && req.method === 'POST') {
      const body = await readJson(req);
      const agent = owned(typeof body.agent_id === 'string' ? body.agent_id : undefined, workspace);
      if (!agent) throw new HttpError(404, 'Unknown agent');
      const journeyId = String(body.journey_id ?? '');
      if (!JOURNEY_ID.test(journeyId)) throw new HttpError(400, 'Walkthrough id must be lowercase letters, digits and dashes');
      let start: URL;
      try {
        start = new URL(String(body.start_url ?? ''));
      } catch {
        throw new HttpError(400, 'Start page must be a full URL, like https://www.example.com/');
      }
      if (!/^https?:$/.test(start.protocol) || !agent.allowedDomains.includes(start.hostname)) {
        throw new HttpError(400, `Start page must be on one of this agent's websites: ${agent.allowedDomains.join(', ')}`);
      }
      // shortcut: one sandbox browser for the whole server; another workspace's open one is never closed for you
      if (sandbox && sandbox.state !== 'closed' && agents.get(sandbox.options.agentId)?.workspaceId !== workspace) {
        throw new HttpError(409, 'The recording browser is in use. Try again in a few minutes.');
      }
      await sandbox?.close('Replaced by a new recording.');
      sandbox = undefined;
      // The widget in the sandbox calls this server by the address the dashboard used (Railway: the public https URL).
      const proto = trustProxy && req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
      const widget = widgetJs && req.headers.host ? { js: widgetJs, api: `${proto}://${req.headers.host}` } : undefined;
      const options = { agentId: agent.id, allowedDomains: agent.allowedDomains, journeyId, startUrl: start.href, widget, allowLocal: sandboxAllowLocal };
      sandbox = await startSandbox(options);
      log({ event: 'sandbox_start', agent: agent.id, journey: journeyId });
      return json(res, 200, { id: sandbox.id, viewport: VIEWPORT });
    }

    const m = /^\/sandbox\/([^/]+)\/(events|input|mode|replay)$|^\/sandbox\/([^/]+)$/.exec(path);
    const current = sandbox;
    if (!m || !current || current.id !== (m[1] ?? m[3]) || current.state === 'closed' || !owned(current.options.agentId, workspace)) {
      throw new HttpError(404, 'This recording has ended. Start a new one.');
    }
    const action = m[2];

    if (!action && req.method === 'DELETE') {
      await current.close('Closed by you.');
      sandbox = undefined;
      res.writeHead(204).end();
      return;
    }
    if (action === 'events' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      const unsubscribe = current.subscribe((e) => {
        // A slow connection: skip frames instead of queueing them, or the picture falls further behind (the next one is fresher anyway).
        if (e.type === 'frame' && res.writableNeedDrain) return;
        res.write(`data: ${JSON.stringify(e)}\n\n`);
        if (e.type === 'state' && e.state === 'closed') res.end();
      });
      res.on('close', unsubscribe);
      return;
    }
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
    if (action === 'input') {
      const input = parseInput(await readJson(req));
      if (!input) throw new HttpError(400, 'Unknown input');
      await current.input(input).catch(() => {}); // a click on a page that is navigating away is fine to drop
      res.writeHead(204).end();
      return;
    }
    if (action === 'mode') {
      current.setMode((await readJson(req)).record === true);
      return json(res, 200, { ok: true });
    }
    // replay: the author's current draft, checked like any saved journey and only for this sandbox's walkthrough.
    const body = await readJson(req, MAX_ADMIN_BODY_BYTES);
    const journey = validated(() => parseJourney(body.journey));
    if (journey.journey_id !== current.options.journeyId) throw new HttpError(400, 'This browser was opened for another walkthrough');
    if (current.state !== 'recording') throw new HttpError(409, 'Wait for the browser to finish');
    return json(res, 200, await current.runReplay(journey));
  };

  /**
   * Test chat (plan Phase 5): the dashboard talks to an agent without embedding it, even while it is off.
   * Stateless: the dashboard sends the chat so far as plain text. Same prompt, tools, daily cap and token count as visitors.
   */
  const testChat = async (req: IncomingMessage, res: ServerResponse, agent: Agent) => {
    const body = await readJson(req, MAX_ADMIN_BODY_BYTES);
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text || text.length > agent.limits.maxMessageChars) throw new HttpError(400, `Message must be 1 to ${agent.limits.maxMessageChars} characters`);
    const history = Array.isArray(body.history) ? body.history : [];
    if (history.length > agent.limits.maxTurns * 2) throw new HttpError(400, 'This chat has reached its length limit. Start a new one.');
    const turns: Turn[] = history.map((m: unknown) => {
      const { role, text: content } = (m ?? {}) as { role?: unknown; text?: unknown };
      if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string' || content.length > 8000) throw new HttpError(400, 'Bad chat history');
      return [{ role, content }];
    });

    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    const send = (e: ServerEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    const used = await store.tokensUsed(agent.id, today());
    if (used >= agent.limits.dailyTokenCap) {
      send({ type: 'text', text: CAP_TEXT });
    } else {
      const abort = new AbortController();
      res.on('close', () => abort.abort());
      try {
        const result = await runTurn(llm, agent, turns, text, send, abort.signal, undefined, await findKnowledge(agent, text, abort.signal));
        await store.addTokens(agent.id, today(), (result.usage?.inputTokens ?? 0) + (result.usage?.outputTokens ?? 0));
        log({ event: 'test_message', agent: agent.id, model: result.model, tokens_in: result.usage?.inputTokens, tokens_out: result.usage?.outputTokens });
      } catch (error) {
        if (!abort.signal.aborted) {
          log({ level: 'error', event: 'llm_error', agent: agent.id, error: (error as Error).message });
          send({ type: 'error', message: ERROR_TEXT });
        }
      }
    }
    send({ type: 'done' });
    res.end();
  };

  /** Knowledge tab (plan 5.6): list, add (pasted text, a file or a web page) and delete an agent's sources. */
  const knowledgeRoute = async (req: IncomingMessage, res: ServerResponse, agent: Agent, sourceId: string | undefined, workspace: string) => {
    if (req.method === 'GET' && !sourceId) return json(res, 200, { enabled: !!llm.embeddingModel, sources: await store.listKnowledge(agent.id) });
    if (req.method === 'DELETE' && sourceId) {
      if (!(await store.deleteKnowledge(agent.id, sourceId))) throw new HttpError(404, 'Unknown source');
      log({ event: 'admin_delete_knowledge', agent: agent.id, source: sourceId });
      res.writeHead(204).end();
      return;
    }
    if (req.method !== 'POST' || sourceId) throw new HttpError(405, 'Method not allowed');
    const model = llm.embeddingModel;
    if (!model) throw new HttpError(503, 'Knowledge is off on this server: set EMBEDDING_MODEL');
    if (!allow(`knowledge:${workspace}`, KNOWLEDGE_ADDS_PER_MINUTE)) throw new HttpError(429, 'Too many uploads; wait a minute');
    const body = await readJson(req, MAX_KNOWLEDGE_BODY_BYTES);
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    let source: { title: string; kind: KnowledgeSource['kind']; url: string | null; text: string };
    try {
      if (body.kind === 'text') {
        source = { title: str(body.title).trim(), kind: 'text', url: null, text: str(body.text) };
        if (!source.title) throw new KnowledgeError('Give the text a title; answers cite it');
      } else if (body.kind === 'file') {
        const data = Buffer.from(str(body.data), 'base64');
        if (data.length > MAX_FILE_BYTES) throw new KnowledgeError('Files can be 5 MB at most');
        source = { title: str(body.name).trim(), kind: 'file', url: null, text: await fileText(str(body.name), data) };
      } else if (body.kind === 'url') {
        const page = await fetchPage(str(body.url).trim(), sandboxAllowLocal);
        source = { title: page.title, kind: 'url', url: page.url, text: page.text };
      } else {
        throw new KnowledgeError('Unknown kind of source');
      }
    } catch (error) {
      if (error instanceof KnowledgeError) throw new HttpError(400, error.message);
      throw error;
    }
    const text = source.text.trim();
    if (!text) throw new HttpError(400, 'No text found in it');
    if (text.length > MAX_SOURCE_CHARS) throw new HttpError(400, `That’s ${text.length.toLocaleString('en')} characters; ${MAX_SOURCE_CHARS.toLocaleString('en')} at most. Split it into parts.`);
    const chunks = chunkText(text);
    if (!chunks.length) throw new HttpError(400, 'No text found in it');
    const used = (await store.listKnowledge(agent.id)).reduce((n, s) => n + s.chunks, 0);
    if (used + chunks.length > MAX_AGENT_CHUNKS) throw new HttpError(400, 'This agent’s knowledge is full. Delete a source first.');
    let vectors: number[][];
    try {
      const result = await embed(llm, chunks);
      vectors = result.vectors;
      log({ event: 'admin_add_knowledge', agent: agent.id, kind: source.kind, chunks: chunks.length, embedding_tokens: result.tokens });
    } catch (error) {
      if (error instanceof LlmError) throw new HttpError(502, `The embedding provider failed: ${error.message}`);
      throw error;
    }
    const saved = await store.addKnowledge(agent.id, { title: source.title.slice(0, 200) || 'Untitled', kind: source.kind, url: source.url, chars: text.length, model },
      chunks.map((c, i) => ({ text: c, embedding: vectors[i] })));
    return json(res, 200, saved);
  };

  const unclaimed = () => [...agents.values()].filter((a) => a.workspaceId === null);

  const admin = async (req: IncomingMessage, res: ServerResponse, path: string, { workspace, user }: { workspace: string; user: { name: string; email: string } }) => {
    if (path.startsWith('/sandbox')) return sandboxRoute(req, res, path, workspace);
    if (req.method === 'GET' && path === '/me') {
      // `unclaimed` only when there is a token to claim them with.
      return json(res, 200, { name: user.name, email: user.email, unclaimed: adminDigest ? unclaimed().length : 0 });
    }
    if (req.method === 'POST' && path === '/claim') {
      // Agents from before login (and folder seeds) have no owner; knowing ADMIN_TOKEN proves you ran this server before.
      if (!isAdminToken((await readJson(req)).admin_token)) throw new HttpError(403, 'That isn’t this server’s ADMIN_TOKEN');
      const claimed = unclaimed();
      for (const agent of claimed) {
        agent.workspaceId = workspace;
        await store.saveAgent(agent);
      }
      log({ event: 'admin_claim', workspace, agents: claimed.map((a) => a.id) });
      return json(res, 200, { claimed: claimed.map((a) => a.id) });
    }
    const chat = /^\/agents\/([^/]+)\/chat$/.exec(path);
    if (chat && req.method === 'POST') {
      const agent = owned(decodeURIComponent(chat[1]), workspace);
      if (!agent) throw new HttpError(404, 'Unknown agent');
      return testChat(req, res, agent);
    }
    const chats = /^\/agents\/([^/]+)\/chats$/.exec(path);
    if (chats && req.method === 'GET') {
      const agent = owned(decodeURIComponent(chats[1]), workspace);
      if (!agent) throw new HttpError(404, 'Unknown agent');
      return json(res, 200, await store.listChats(agent.id, MONITOR_CHATS));
    }
    const kn = /^\/agents\/([^/]+)\/knowledge(?:\/([^/]+))?$/.exec(path);
    if (kn) {
      const agent = owned(decodeURIComponent(kn[1]), workspace);
      if (!agent) throw new HttpError(404, 'Unknown agent');
      return knowledgeRoute(req, res, agent, kn[2] && decodeURIComponent(kn[2]), workspace);
    }
    if (req.method === 'GET' && path === '/agents') {
      return json(res, 200, [...agents.values()].filter((a) => a.workspaceId === workspace)
        .map((a) => ({ id: a.id, name: a.name, enabled: a.enabled, allowed_domains: a.allowedDomains, journeys: a.journeys.size })));
    }
    const m = /^\/agents\/([^/]+)(?:\/journeys\/([^/]+)(\/screenshots)?)?$/.exec(path);
    if (!m) throw new HttpError(404, 'Not found');
    const id = decodeURIComponent(m[1]);
    const journeyId = m[2] && decodeURIComponent(m[2]);
    const existing = owned(id, workspace);
    if (m[3]) {
      if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
      const journey = journeyId ? existing?.journeys.get(journeyId) : undefined;
      if (!journey) throw new HttpError(404, 'Unknown journey');
      const shots = await store.getScreenshots(id, journeyId);
      return json(res, 200, Object.fromEntries(journey.steps.map((s) => [s.id, shots[stepKey(s)]]).filter(([, v]) => v)));
    }
    const body = req.method === 'PUT' ? await readJson(req, MAX_ADMIN_BODY_BYTES) : {};

    if (!journeyId && req.method === 'GET') {
      if (!existing) throw new HttpError(404, 'Unknown agent');
      return json(res, 200, agentDetail(existing));
    }
    if (!journeyId && req.method === 'PUT') {
      // Create or replace the settings; journeys stay. Saved = live (shortcut: no draft/publish yet, plan 5.7).
      const agent = validated(() => parseAgent(id, body));
      // Ids are global (they are in the public snippet), so another workspace's id can't be reused.
      if (!existing && agents.has(id)) throw new HttpError(409, 'An agent with this id already exists. Pick another name.');
      agent.journeys = existing?.journeys ?? new Map();
      agent.workspaceId = workspace;
      await store.saveAgent(agent);
      agents.set(id, agent);
      log({ event: 'admin_save_agent', agent: id });
      return json(res, 200, agentDetail(agent));
    }
    if (journeyId && req.method === 'PUT') {
      if (!existing) throw new HttpError(404, 'Unknown agent');
      const journey = validated(() => parseJourney(body));
      if (journey.journey_id !== journeyId) throw new HttpError(400, 'journey_id must match the URL');
      return json(res, 200, await saveJourney(existing, journey));
    }
    if (journeyId && req.method === 'DELETE') {
      if (!existing?.journeys.has(journeyId)) throw new HttpError(404, 'Unknown journey');
      await store.deleteJourney(id, journeyId);
      existing.journeys.delete(journeyId);
      log({ event: 'admin_delete_journey', agent: id, journey: journeyId });
      res.writeHead(204).end();
      return;
    }
    throw new HttpError(405, 'Method not allowed');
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

/**
 * The session is gone, so its agent (and allowed origins) is unknown. The 401 still carries CORS headers: without them the
 * browser hides it as a network error and the widget can't tell it to start a new chat. The body holds nothing private.
 */
function expired(res: ServerResponse, origin: string | undefined): never {
  if (origin) res.setHeader('access-control-allow-origin', origin).setHeader('vary', 'Origin');
  throw new HttpError(401, 'Chat session expired; start a new one');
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

/** Validation errors from untrusted input become 400s with their message. */
function validated<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (error instanceof AgentError || error instanceof JourneyError) throw new HttpError(400, error.message);
    throw error;
  }
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json',
};

/** The raw request body, refused as soon as it is over the limit (checked on the header first, then while reading). */
async function readBytes(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  if (Number(req.headers['content-length']) > maxBytes) throw new HttpError(413, 'Request too large');
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, 'Request too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, 'Request too large');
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
