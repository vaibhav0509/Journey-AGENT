import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { DEFAULT_APPEARANCE, DEFAULT_CONVERSATION, loadAgents, type Agent } from './agents.ts';
import { createAuth } from './auth.ts';
import { NO_REPLY_TEXT, OFFER_TEXT, offerable, pickCandidates, systemPrompt } from './chat.ts';
import { CAP_TEXT, createApp, ERROR_TEXT, TURN_LIMIT_TEXT, type AppOptions } from './server.ts';
import { memoryStore } from './store.ts';
import { parseInput, replayKey, stepKey } from './sandbox.ts';

const ORIGIN = 'http://localhost:4173';
const demoJourney = await readFile(new URL('../agents/demo/journeys/import-contacts.json', import.meta.url), 'utf8');

// Fake model: each test sets `reply`; request bodies are recorded.
let reply: (body: any, res: ServerResponse) => void;
const llmRequests: any[] = [];
const llm = createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  llmRequests.push(JSON.parse(raw));
  reply(JSON.parse(raw), res);
});
const sse = (res: ServerResponse, chunks: unknown[]) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.end('data: [DONE]\n\n');
};
const say = (text: string, tokens = 10) => (_b: unknown, res: ServerResponse) =>
  sse(res, [{ choices: [{ delta: { content: text } }] }, { choices: [], usage: { prompt_tokens: tokens, completion_tokens: 0 } }]);
const callTool = (journeyId: string) => (_b: unknown, res: ServerResponse) =>
  sse(res, [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'run_journey', arguments: JSON.stringify({ journey_id: journeyId }) } }] } }] }]);

const SITE = 'http://dash.test'; // the server's public address in these tests (BETTER_AUTH_URL)
const CLAIM_TOKEN = 'k'.repeat(40);

/**
 * An app with login on. `owner()` signs a new user up and claims the folder agents with ADMIN_TOKEN;
 * `user()` signs up someone else. Both return a caller for /admin/v1 with that user's session cookie.
 */
let signUps = 0; // one count for the file: Better Auth's login rate limit is shared by every app in this process
async function adminApp(options: Partial<AppOptions> & { agents: Map<string, Agent> }) {
  const store = options.store ?? memoryStore();
  const auth = createAuth({ store, secret: randomBytes(32).toString('hex'), baseURL: SITE });
  // Behind a "proxy", so each sign-up below can come from its own address and stay under the login rate limit (3 per 10 s per IP).
  const app = createApp({ llm: { baseUrl: 'http://localhost:1/v1', apiKey: '', model: 'test', timeoutMs: 2000, maxOutputTokens: 100 }, log: () => {}, store, auth, adminToken: CLAIM_TOKEN, trustProxy: true, ...options });
  await new Promise<void>((r) => app.listen(0, r));
  const url = `http://localhost:${(app.address() as AddressInfo).port}`;
  const as = (cookie: string) => (method: string, path: string, body?: unknown, origin = SITE) =>
    fetch(`${url}/admin/v1${path}`, { method, headers: { cookie, origin }, body: body === undefined ? undefined : JSON.stringify(body) });
  const user = async () => {
    const res = await fetch(`${url}/api/auth/sign-up/email`, {
      method: 'POST', headers: { origin: SITE, 'content-type': 'application/json', 'x-real-ip': `10.0.${Math.floor(++signUps / 250)}.${signUps % 250 + 1}` },
      body: JSON.stringify({ name: 'Tester', email: `${randomUUID()}@example.test`, password: 'correct horse battery' }),
    });
    assert.equal(res.status, 200, await res.clone().text());
    return as(res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '));
  };
  const owner = async () => {
    const call = await user();
    assert.equal((await call('POST', '/claim', { admin_token: CLAIM_TOKEN })).status, 200);
    return call;
  };
  return { app, url, user, owner, anonymous: as('') };
}

let api: Server;
let base: string;
const logs: Record<string, unknown>[] = [];

async function writeAgent(dir: string, id: string, config: Record<string, unknown>) {
  await mkdir(join(dir, id, 'journeys'), { recursive: true });
  await writeFile(join(dir, id, 'agent.json'), JSON.stringify({ name: id, enabled: true, allowed_domains: ['localhost'], ...config }));
  await writeFile(join(dir, id, 'system.md'), `You are the ${id} assistant.`);
  await writeFile(join(dir, id, 'journeys', 'import-contacts.json'), demoJourney);
}

before(async () => {
  await new Promise<void>((r) => llm.listen(0, r));
  const dir = await mkdtemp(join(tmpdir(), 'agents-'));
  await writeAgent(dir, 'shop', {});
  await writeAgent(dir, 'off', { enabled: false });
  await writeAgent(dir, 'short', { limits: { max_turns: 1 } });
  await writeAgent(dir, 'capped', { limits: { daily_token_cap: 100 } });
  await writeAgent(dir, 'strict', { limits: { requests_per_minute_per_session: 1 } });
  await writeAgent(dir, 'talk', { conversation: { voice: true } });
  await writeAgent(dir, 'talkcap', { conversation: { voice: true }, limits: { daily_token_cap: 2 } });
  const agents = await loadAgents(dir);
  const llmUrl = `http://localhost:${(llm.address() as AddressInfo).port}/v1`;
  api = createApp({ agents, llm: { baseUrl: llmUrl, apiKey: '', model: 'test', timeoutMs: 2000, maxOutputTokens: 100, sttModel: 'stt-test', ttsModel: 'tts-test', ttsVoice: 'nadine' }, log: (e) => logs.push(e) });
  await new Promise<void>((r) => api.listen(0, r));
  base = `http://localhost:${(api.address() as AddressInfo).port}`;
});
after(() => {
  api.close();
  llm.close();
});
beforeEach(() => {
  llmRequests.length = 0;
  logs.length = 0;
});

const start = (agent_id: string, origin = ORIGIN) =>
  fetch(`${base}/v1/chat/start`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ agent_id }) });
const token = async (agent = 'shop') => ((await (await start(agent)).json()) as { session_token: string }).session_token;
const message = (t: string | undefined, text: string, origin = ORIGIN) =>
  fetch(`${base}/v1/chat/message`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) },
    body: JSON.stringify({ text }),
  });
const events = async (res: Response) =>
  (await res.text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));

test('start: refuses unknown agents, other websites and disabled agents', async () => {
  assert.equal((await start('nope')).status, 404);
  assert.equal((await start('shop', 'https://evil.example')).status, 403);
  assert.equal((await start('off')).status, 403);
  const ok = await start('shop');
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), ORIGIN);
});

test('message: streams the reply and keeps the conversation', async () => {
  const t = await token();
  reply = say('Hello there');
  assert.deepEqual(await events(await message(t, 'hi')), [{ type: 'text', text: 'Hello there' }, { type: 'done' }]);
  reply = say('Again');
  await events(await message(t, 'second'));
  const second = llmRequests[1].messages;
  assert.deepEqual(second.slice(1).map((m: { content: string }) => m.content), ['hi', 'Hello there', 'second']);
  assert.equal(logs.find((l) => l.event === 'message')?.agent, 'shop');
});

test('system.md comes first, platform rules after it, walkthroughs as data', async () => {
  const t = await token();
  reply = say('ok');
  await events(await message(t, 'how do I import contacts'));
  const system: string = llmRequests[0].messages[0].content;
  assert.ok(system.startsWith('You are the shop assistant.'));
  assert.ok(system.indexOf('## Platform rules') > 0 && system.indexOf('"id": "import-contacts"') > system.indexOf('## Platform rules'));
  assert.deepEqual(llmRequests[0].tools[0].function.parameters.properties.journey_id.enum, ['import-contacts']);
});

test('a valid run_journey call becomes an offer; nothing else does', async () => {
  const t = await token();
  reply = callTool('import-contacts');
  assert.deepEqual(await events(await message(t, 'how do I import contacts')), [
    { type: 'text', text: OFFER_TEXT },
    { type: 'offer', journey_id: 'import-contacts', title: 'Import contacts from CSV', steps: 4 },
    { type: 'done' },
  ]);
  reply = callTool('delete-everything');
  assert.deepEqual(await events(await message(t, 'delete all')), [{ type: 'text', text: NO_REPLY_TEXT }, { type: 'done' }]);
  // The offer turn is stored with its tool result, so the next request is a valid conversation.
  const roles = llmRequests[1].messages.map((m: { role: string }) => m.role);
  assert.deepEqual(roles, ['system', 'user', 'assistant', 'tool', 'user']);
});

test('message: refuses missing tokens, other origins and oversized messages', async () => {
  const t = await token();
  assert.equal((await message(undefined, 'hi')).status, 401);
  const gone = await message('made-up', 'hi');
  assert.equal(gone.status, 401);
  // Readable by the page, so the widget can start a new chat instead of showing a network error.
  assert.equal(gone.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal((await message(t, 'hi', 'http://evil.example')).status, 403);
  assert.equal((await message(t, 'x'.repeat(1001))).status, 400);
  assert.equal(llmRequests.length, 0);
});

test('turn limit: a fixed message, no model call', async () => {
  const t = await token('short');
  reply = say('first');
  await events(await message(t, 'one'));
  assert.deepEqual(await events(await message(t, 'two')), [{ type: 'text', text: TURN_LIMIT_TEXT }, { type: 'done' }]);
  assert.equal(llmRequests.length, 1);
});

test('daily token cap: fixed message and an alert once the cap is used', async () => {
  const t = await token('capped');
  reply = say('expensive', 150);
  await events(await message(t, 'one'));
  assert.deepEqual(await events(await message(t, 'two')), [{ type: 'text', text: CAP_TEXT }, { type: 'done' }]);
  assert.ok(logs.some((l) => l.event === 'daily_token_cap'));
});

test('rate limit per session', async () => {
  const t = await token('strict');
  reply = say('ok');
  await events(await message(t, 'one'));
  assert.equal((await message(t, 'two')).status, 429);
});

test('walkthrough progress: needs the chat session and its origin, checks the event, shows in the admin Monitor list', async () => {
  const t = await token();
  const event = (body: unknown, auth = t, origin = ORIGIN) =>
    fetch(`${base}/v1/chat/event`, { method: 'POST', headers: { origin, authorization: `Bearer ${auth}` }, body: JSON.stringify(body) });
  assert.equal((await event({ journey_id: 'import-contacts', status: 'step', step: 2 })).status, 204);
  assert.equal((await event({ journey_id: 'import-contacts', status: 'step', step: 2 }, 'nope')).status, 401);
  assert.equal((await event({ journey_id: 'import-contacts', status: 'step', step: 2 }, t, 'https://evil.test')).status, 403);
  for (const bad of [{ journey_id: 'nope', status: 'step', step: 1 }, { journey_id: 'import-contacts', status: 'hacked', step: 1 }, { journey_id: 'import-contacts', status: 'step', step: 99 }]) {
    assert.equal((await event(bad)).status, 400, JSON.stringify(bad));
  }
});

test('model failure: a friendly error event, logged', async () => {
  const t = await token();
  reply = (_b, res) => res.writeHead(400).end('bad');
  assert.deepEqual(await events(await message(t, 'hi')), [{ type: 'error', message: ERROR_TEXT }, { type: 'done' }]);
  assert.ok(logs.some((l) => l.event === 'llm_error'));
});

test('config and journey endpoints, with the kill switch', async () => {
  const config = await fetch(`${base}/v1/agents/shop/config`, { headers: { origin: ORIGIN } });
  assert.deepEqual(await config.json(), { enabled: true, name: 'shop', appearance: DEFAULT_APPEARANCE, conversation: DEFAULT_CONVERSATION, default_mode: 'guide', server_voice: false });
  assert.equal(config.headers.get('access-control-allow-origin'), ORIGIN);
  const journey = await fetch(`${base}/v1/agents/shop/journeys/import-contacts`);
  assert.equal(((await journey.json()) as { steps: unknown[] }).steps.length, 4);
  assert.deepEqual(await (await fetch(`${base}/v1/agents/off/config`)).json(), { enabled: false, name: 'off', appearance: DEFAULT_APPEARANCE, conversation: DEFAULT_CONVERSATION, default_mode: 'guide', server_voice: false });
  assert.equal((await fetch(`${base}/v1/agents/off/journeys/import-contacts`)).status, 404);
  assert.equal((await fetch(`${base}/v1/agents/shop/journeys/nope`)).status, 404);
});

test('per-IP limit uses X-Real-IP only behind a trusted proxy; /widget.js is served', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agents-'));
  await writeAgent(dir, 'tiny', { limits: { requests_per_minute_per_ip: 1 } });
  const agents = await loadAgents(dir);
  const llmConfig = { baseUrl: 'http://localhost:1/v1', apiKey: '', model: 'test', timeoutMs: 2000, maxOutputTokens: 100 };
  for (const trustProxy of [true, false]) {
    const app = createApp({ agents, llm: llmConfig, log: () => {}, trustProxy, widgetJs: 'window.w=1' });
    await new Promise<void>((r) => app.listen(0, r));
    const url = `http://localhost:${(app.address() as AddressInfo).port}`;
    const startAs = (ip: string) =>
      fetch(`${url}/v1/chat/start`, { method: 'POST', headers: { origin: ORIGIN, 'x-real-ip': ip }, body: JSON.stringify({ agent_id: 'tiny' }) });
    assert.equal((await startAs('1.1.1.1')).status, 200);
    assert.equal((await startAs('1.1.1.1')).status, 429);
    // Trusted: a different visitor has their own limit. Untrusted: the header is ignored, so it is the same client.
    assert.equal((await startAs('2.2.2.2')).status, trustProxy ? 200 : 429);
    const widget = await fetch(`${url}/widget.js`);
    assert.equal(widget.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal(await widget.text(), 'window.w=1');
    app.close();
  }
  assert.equal((await fetch(`${base}/widget.js`)).status, 404); // no widget passed
});

test('admin API: off without login, needs a session, agents belong to one workspace, claim with ADMIN_TOKEN', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agents-'));
  await writeAgent(dir, 'shop', {});
  const { app, url, user, owner, anonymous } = await adminApp({ agents: await loadAgents(dir), dashboard: new Map([['index.html', Buffer.from('<h1>dash</h1>')]]) });
  try {
    assert.equal((await fetch(`${base}/admin/v1/agents`)).status, 404, 'off when login is not configured');
    assert.equal((await anonymous('GET', '/agents')).status, 401);
    assert.deepEqual(await (await anonymous('GET', '/auth')).json(), { google: false }, 'the sign-in page can ask what is offered');

    // Folder agents have no owner: invisible to a new user until they claim them with the old token.
    const stranger = await user();
    assert.deepEqual(await (await stranger('GET', '/agents')).json(), []);
    assert.equal(((await (await stranger('GET', '/me')).json()) as any).unclaimed, 1);
    assert.equal((await stranger('POST', '/claim', { admin_token: 'wrong' })).status, 403);
    const call = await owner();
    assert.deepEqual(await (await call('GET', '/agents')).json(), [{ id: 'shop', name: 'shop', enabled: true, allowed_domains: ['localhost'], journeys: 1 }]);
    // Another workspace's agent looks missing, and its id can't be taken over.
    assert.equal((await stranger('GET', '/agents/shop')).status, 404);
    assert.equal((await stranger('GET', '/agents/shop/chats')).status, 404);
    assert.equal((await stranger('PUT', '/agents/shop', { name: 'x', enabled: true, allowed_domains: ['localhost'], system_md: 'x' })).status, 409);
    assert.equal((await stranger('DELETE', '/agents/shop/journeys/import-contacts')).status, 404);
    // A write from another site is refused even with the cookie.
    assert.equal((await call('POST', '/claim', { admin_token: CLAIM_TOKEN }, 'https://evil.test')).status, 403);

    const detail = (await (await call('GET', '/agents/shop')).json()) as Record<string, any>;
    assert.equal(detail.system_md, 'You are the shop assistant.');
    const { id: _id, journeys: _journeys, ...settings } = detail;
    const edited = { ...settings, system_md: 'You sell shoes.', enabled: false };
    assert.equal((await call('PUT', '/agents/shop', edited)).status, 200);
    assert.equal(((await (await fetch(`${url}/v1/agents/shop/config`)).json()) as { enabled: boolean }).enabled, false, 'kill switch applies at once');
    assert.equal(((await (await call('GET', '/agents/shop')).json()) as any).journeys.length, 1, 'saving settings keeps journeys');

    const looks = { ...settings.appearance, color: '#0B996E', layout: 'panel', greeting: 'Need a hand?', hidden_pages: ['/billing/*'], subtitle: 'Replies in seconds', waiting: ['Thinking…'], launcher: 'storm', launcher_motion: 'float' };
    assert.equal((await call('PUT', '/agents/shop', { ...edited, appearance: looks })).status, 200);
    assert.deepEqual(((await (await fetch(`${url}/v1/agents/shop/config`)).json()) as any).appearance, { ...looks, color: '#0b996e' }, 'the widget gets the new look');
    for (const bad of [{ color: 'red' }, { layout: 'centered' }, { launcher: 'rasengan' }, { launcher_motion: 'spin' }, { hidden_pages: ['billing'] }, { placeholder: '' }, { title: 'x'.repeat(41) }, { waiting: ['a', 'b', 'c', 'd', 'e', 'f'] }]) {
      assert.equal((await call('PUT', '/agents/shop', { ...edited, appearance: { ...looks, ...bad } })).status, 400, JSON.stringify(bad));
    }
    const conversation = {
      starters: ['Hi!'], suggestions: ['How do I import?'], pages: [{ path: '/import/*', starters: ['Importing?'], suggestions: [] }],
      checklist: { title: 'Get started', items: [{ label: 'Import contacts', journey_id: 'import-contacts' }, { label: 'Gone', journey_id: 'deleted' }] },
      voice: true,
    };
    const capabilities = { off_journeys: ['import-contacts'], this_page_only: true, default_mode: 'drive' };
    assert.equal((await call('PUT', '/agents/shop', { ...edited, conversation, capabilities })).status, 200);
    const config = (await (await fetch(`${url}/v1/agents/shop/config`)).json()) as any;
    assert.deepEqual(config.conversation.checklist.items, [conversation.checklist.items[0]], 'items of deleted walkthroughs are left out');
    assert.deepEqual(config.conversation.pages, conversation.pages);
    assert.equal(config.default_mode, 'drive');
    assert.equal(config.conversation.voice, true);
    assert.equal(config.off_journeys, undefined, 'the widget gets only what it shows');
    for (const bad of [
      { conversation: { starters: ['a', 'b', 'c', 'd'] } }, { conversation: { suggestions: [''] } }, { conversation: { pages: [{ path: 'import' }] } },
      { conversation: { checklist: { items: [{ label: 'x' }] } } }, { capabilities: { default_mode: 'auto' } }, { capabilities: { this_page_only: 'yes' } },
      { conversation: { voice: 'yes' } },
    ]) {
      assert.equal((await call('PUT', '/agents/shop', { ...edited, ...bad })).status, 400, JSON.stringify(bad));
    }
    const chats = (await (await call('GET', '/agents/shop/chats')).json()) as unknown[];
    assert.deepEqual(chats, [], 'no visitor chats on this app yet');
    assert.equal((await fetch(`${url}/admin/v1/agents/shop/chats`)).status, 401);
    const bad = await call('PUT', '/agents/shop', { ...edited, allowed_domains: [] });
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: string }).error, /allowed_domains/);
    assert.equal((await call('PUT', '/agents/Bad_Id', edited)).status, 400);
    assert.equal((await call('PUT', '/agents/new-one', { ...edited, name: 'New' })).status, 200, 'PUT creates');

    const journey = JSON.parse(demoJourney);
    assert.equal((await call('PUT', '/agents/shop/journeys/other-id', journey)).status, 400, 'id must match the URL');
    assert.equal((await call('PUT', '/agents/shop/journeys/import-contacts', { ...journey, steps: [] })).status, 400);
    journey.steps[0].narration = 'Edited narration.';
    const saved = (await (await call('PUT', '/agents/shop/journeys/import-contacts', journey)).json()) as { version: number };
    assert.equal(saved.version, journey.version + 1, 'each save is a new version');
    const served = (await (await fetch(`${url}/v1/agents/new-one/journeys/import-contacts`)).status);
    assert.equal(served, 404);
    assert.equal((await call('DELETE', '/agents/shop/journeys/import-contacts')).status, 204);
    assert.equal((await call('DELETE', '/agents/shop/journeys/import-contacts')).status, 404);

    const page = await fetch(`${url}/dashboard/agents/shop`);
    assert.equal(await page.text(), '<h1>dash</h1>', 'unknown dashboard paths get index.html');
    assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  } finally {
    app.close();
  }
});

test('sandbox API: checks the start page and walkthrough id, and knows only the current sandbox', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agents-'));
  await writeAgent(dir, 'shop', {});
  const started: unknown[] = [];
  // No real browser here; e2e/dashboard.spec.ts drives a real one.
  const journey = { ...JSON.parse(demoJourney), journey_id: 'buy-shoes' };
  const fake = {
    id: 'fake-id', state: 'recording', close: async () => {}, options: { agentId: 'shop', journeyId: 'buy-shoes' }, passed: undefined as unknown,
    runReplay: async (j: any) => (fake.passed = { key: replayKey(j), shots: { [stepKey(j.steps[0])]: { image: 'abc', box: null } } }, { passed: true }),
  };
  const { app, url, user, owner } = await adminApp({ agents: await loadAgents(dir), widgetJs: 'window.w=1', startSandbox: async (o) => (started.push(o), fake as never) });
  const call = await owner();
  const post = (path: string, body: unknown) => call('POST', path, body);
  const ok = { agent_id: 'shop', journey_id: 'buy-shoes', start_url: 'http://localhost:4173/' };
  const put = (j: unknown) => call('PUT', '/agents/shop/journeys/buy-shoes', j);
  try {
    const refused = await post('/sandbox', { ...ok, start_url: 'http://169.254.169.254/latest/meta-data' });
    assert.equal(refused.status, 400);
    assert.match(((await refused.json()) as { error: string }).error, /one of this agent's websites/);
    assert.equal((await post('/sandbox', { ...ok, start_url: 'file:///etc/passwd' })).status, 400);
    assert.equal((await post('/sandbox', { ...ok, journey_id: '../x' })).status, 400);
    assert.equal((await post('/sandbox', { ...ok, agent_id: 'nope' })).status, 404);
    assert.equal(started.length, 0, 'nothing starts on bad input');

    const res = await post('/sandbox', ok);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { id: 'fake-id', viewport: { width: 1280, height: 800 } });
    assert.equal((started[0] as { allowLocal: boolean }).allowLocal, false, 'never local unless the server says so');
    assert.deepEqual((started[0] as { widget: unknown }).widget, { js: 'window.w=1', api: new URL(url).origin }, 'the widget calls this server back');
    assert.equal((await post('/sandbox/other-id/input', { type: 'click', x: 1, y: 1 })).status, 404);
    assert.equal((await post('/sandbox/fake-id/input', { type: 'click', x: 99999, y: 1 })).status, 400);
    assert.equal((await put(journey)).status, 409, 'new steps need a passing replay first');
    assert.equal((await post('/sandbox/fake-id/replay', { journey: { ...journey, journey_id: 'other' } })).status, 400, 'only this sandbox\'s walkthrough');
    assert.equal((await post('/sandbox/fake-id/replay', { journey })).status, 200);
    assert.equal((await put(journey)).status, 200, 'saves once the same steps replayed');
    const shots = await (await call('GET', '/agents/shop/journeys/buy-shoes/screenshots')).json();
    assert.deepEqual(Object.values(shots as object), [{ image: 'abc', box: null }]);
    assert.equal((await put({ ...journey, steps: [{ ...journey.steps[0], narration: 'Reworded.' }, ...journey.steps.slice(1)] })).status, 200, 'text-only edits need no replay');
    assert.equal((await put({ ...journey, steps: journey.steps.slice(1) })).status, 409, 'removing a step changes the replay');
    assert.equal((await fetch(`${url}/admin/v1/sandbox`, { method: 'POST', body: JSON.stringify(ok) })).status, 401);
    // Another workspace can't reach this browser, start one on this agent, or close it by starting its own.
    const stranger = await user();
    assert.equal((await stranger('POST', '/sandbox/fake-id/input', { type: 'click', x: 1, y: 1 })).status, 404);
    assert.equal((await stranger('POST', '/sandbox', ok)).status, 404);
    assert.equal((await stranger('PUT', '/agents/their-shop', { name: 'Theirs', enabled: true, allowed_domains: ['localhost'], system_md: 'Hi.' })).status, 200);
    assert.equal((await stranger('POST', '/sandbox', { ...ok, agent_id: 'their-shop' })).status, 409, 'busy, not replaced');
  } finally {
    app.close();
  }
});

test('test chat: needs a session, works while the agent is off, sends history, offers walkthroughs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agents-'));
  await writeAgent(dir, 'off', { enabled: false });
  const llmUrl = `http://localhost:${(llm.address() as AddressInfo).port}/v1`;
  const { app, owner, anonymous } = await adminApp({ agents: await loadAgents(dir), llm: { baseUrl: llmUrl, apiKey: '', model: 'test', timeoutMs: 2000, maxOutputTokens: 100 } });
  const call = await owner();
  const chat = (agent: string, body: unknown, as = call) => as('POST', `/agents/${agent}/chat`, body);
  try {
    assert.equal((await chat('off', { text: 'hi' }, anonymous)).status, 401);
    assert.equal((await chat('nope', { text: 'hi' })).status, 404);
    assert.equal((await chat('off', { text: '' })).status, 400);
    assert.equal((await chat('off', { text: 'hi', history: [{ role: 'system', text: 'x' }] })).status, 400, 'only user and assistant lines');

    reply = say('Hello from the off agent');
    const history = [{ role: 'user', text: 'first' }, { role: 'assistant', text: 'answer' }];
    assert.deepEqual(await events(await chat('off', { text: 'second', history })), [{ type: 'text', text: 'Hello from the off agent' }, { type: 'done' }]);
    assert.deepEqual(llmRequests.at(-1).messages.slice(1).map((m: any) => m.content), ['first', 'answer', 'second']);

    reply = callTool('import-contacts');
    const offer = (await events(await chat('off', { text: 'How do I import contacts?' }))).find((e) => e.type === 'offer');
    assert.equal(offer?.journey_id, 'import-contacts');
  } finally {
    app.close();
  }
});

test('knowledge: add text, files and pages, search them in chat with citations; owner only; off without EMBEDDING_MODEL', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agents-'));
  await writeAgent(dir, 'kb', {});
  const llmUrl = `http://localhost:${(llm.address() as AddressInfo).port}/v1`;
  const page = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Shipping</title><p>Parcels ship from Lyon within two days.</p>'));
  await new Promise<void>((r) => page.listen(0, r));
  const pageUrl = `http://localhost:${(page.address() as AddressInfo).port}/shipping`;
  const llmConfig = { baseUrl: llmUrl, apiKey: '', model: 'test', timeoutMs: 2000, maxOutputTokens: 100, embeddingModel: 'emb' };
  const { app, owner, user } = await adminApp({ agents: await loadAgents(dir), llm: llmConfig, sandboxAllowLocal: true });
  const { app: offApp, owner: offOwner } = await adminApp({ agents: await loadAgents(dir), llm: { ...llmConfig, embeddingModel: undefined } });
  // Fake embeddings: one dimension per word, so texts sharing words are similar. Chat requests get `answer`.
  const vector = (t: string) => ['refund', 'refunds', 'days', 'ship', 'parcels', 'lyon', 'price'].map((w) => (t.toLowerCase().includes(w) ? 1 : 0));
  let answer = say('Refunds take five days [1].');
  reply = (body, res) => body.input
    ? res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: body.input.map((t: string, index: number) => ({ index, embedding: vector(t) })), usage: { prompt_tokens: 3 } }))
    : answer(body, res);
  const call = await owner();
  const add = (body: unknown, as = call) => as('POST', '/agents/kb/knowledge', body);
  try {
    assert.equal((await add({ kind: 'text', title: '', text: 'x' })).status, 400, 'text needs a title');
    assert.equal((await add({ kind: 'file', name: 'a.exe', data: 'eA==' })).status, 400);
    assert.equal((await add({ kind: 'url', url: 'ftp://x.test/' })).status, 400);
    assert.equal((await add({ kind: 'text', title: 'Big', text: 'word '.repeat(70_000) })).status, 400, 'too long');

    const text = await (await add({ kind: 'text', title: 'Refund policy', text: 'Refunds take five working days after we receive the item.' })).json();
    assert.deepEqual([text.kind, text.chunks, text.model], ['text', 1, 'emb']);
    const file = await (await add({ kind: 'file', name: 'prices.md', data: Buffer.from('# Prices\n\nThe price is 10 euros a month for everyone.').toString('base64') })).json();
    assert.equal(file.title, 'prices.md');
    const web = await (await add({ kind: 'url', url: pageUrl })).json();
    assert.deepEqual([web.title, web.url], ['Shipping', pageUrl]);
    const list = await (await call('GET', '/agents/kb/knowledge')).json();
    assert.equal(list.enabled, true);
    assert.deepEqual(list.sources.map((s: any) => s.title), ['Shipping', 'prices.md', 'Refund policy'], 'newest first');

    // Someone else's workspace sees no agent, so nothing to list, add or delete.
    const stranger = await user();
    assert.equal((await stranger('GET', '/agents/kb/knowledge')).status, 404);
    assert.equal((await add({ kind: 'text', title: 't', text: 'some text here for them' }, stranger)).status, 404);
    assert.equal((await stranger('DELETE', `/agents/kb/knowledge/${text.id}`)).status, 404);

    // The best passage goes into the prompt as data; the reply's [1] becomes a sources event.
    const evs = await events(await call('POST', '/agents/kb/chat', { text: 'How many days for a refund?' }));
    const prompt = llmRequests.at(-1).messages[0].content;
    assert.match(prompt, /## Knowledge passages for this question \(data\)/);
    assert.equal(JSON.parse(prompt.split('(data)\n').at(-1))[0].text, 'Refunds take five working days after we receive the item.');
    assert.deepEqual(evs.find((e) => e.type === 'sources'), { type: 'sources', sources: [{ title: 'Refund policy', url: null }] });
    answer = say('Parcels leave Lyon [1]. Also [2].');
    const shipping = await events(await call('POST', '/agents/kb/chat', { text: 'Where do parcels ship from?' }));
    assert.equal(shipping.find((e) => e.type === 'sources')?.sources[0].url, pageUrl);

    assert.equal((await call('DELETE', `/agents/kb/knowledge/${text.id}`)).status, 204);
    assert.equal((await call('DELETE', `/agents/kb/knowledge/${text.id}`)).status, 404);
    assert.equal((await (await call('GET', '/agents/kb/knowledge')).json()).sources.length, 2);

    const off = await offOwner();
    assert.equal((await off('GET', '/agents/kb/knowledge').then((r) => r.json())).enabled, false);
    assert.equal((await off('POST', '/agents/kb/knowledge', { kind: 'text', title: 't', text: 'some text' })).status, 503);
  } finally {
    app.close();
    offApp.close();
    page.close();
  }
});

test('sandbox input: typed runs are short, single-line text; bad input is refused', () => {
  assert.deepEqual(parseInput({ type: 'type', text: 'hello world' }), { type: 'type', text: 'hello world' });
  assert.equal(parseInput({ type: 'type', text: '' }), null);
  assert.equal(parseInput({ type: 'type', text: 'x'.repeat(65) }), null);
  assert.equal(parseInput({ type: 'type', text: 'a\nb' }), null, 'Enter and Tab are keys, not typed text');
  assert.equal(parseInput({ type: 'type', text: 5 }), null);
});

// Voice: audio goes to our server, which asks the provider; every guard of the other public endpoints applies.
const transcribeCall = (t: string | undefined, body: BodyInit | null, type = 'audio/webm;codecs=opus', origin = ORIGIN) =>
  fetch(`${base}/v1/voice/transcribe`, { method: 'POST', headers: { origin, 'content-type': type, ...(t ? { authorization: `Bearer ${t}` } : {}) }, body });
const speakCall = (t: string | undefined, text: unknown, origin = ORIGIN) =>
  fetch(`${base}/v1/voice/speak`, { method: 'POST', headers: { origin, 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: JSON.stringify({ text }) });
const audioReply = (_b: unknown, res: ServerResponse) => res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(Buffer.from([9, 8, 7]));

test('voice /config: the widget is told to use the server voice only where the agent has voice on', async () => {
  const config = async (agent: string) => (await (await fetch(`${base}/v1/agents/${agent}/config`, { headers: { origin: ORIGIN } })).json()) as { server_voice: boolean };
  assert.equal((await config('talk')).server_voice, true);
  assert.equal((await config('shop')).server_voice, false, 'voice is off for this agent');
});

test('voice transcribe: audio in, text out; the provider gets the model, format and base64 audio; the words are not logged', async () => {
  const t = await token('talk');
  reply = (_b, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: 'how do I import contacts' }));
  const res = await transcribeCall(t, new Uint8Array([1, 2, 3]));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { text: 'how do I import contacts' });
  assert.deepEqual(llmRequests[0], { model: 'stt-test', input_audio: { data: 'AQID', format: 'webm' } });
  assert.ok(logs.some((l) => l.event === 'voice_transcribe' && l.bytes === 3));
  assert.ok(!JSON.stringify(logs).includes('import contacts'), 'what the visitor said is never logged');
});

test('voice speak: text in, audio out with the model and voice from the settings', async () => {
  const t = await token('talk');
  reply = audioReply;
  const res = await speakCall(t, 'Hello there');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'audio/mpeg');
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [9, 8, 7]);
  assert.deepEqual(llmRequests[0], { model: 'tts-test', input: 'Hello there', response_format: 'mp3', voice: 'nadine' });
  assert.ok(!JSON.stringify(logs).includes('Hello there'));
});

test('voice: needs a chat session from the same website, an agent with voice on, and valid input', async () => {
  reply = audioReply;
  const t = await token('talk');
  assert.equal((await speakCall(undefined, 'hi')).status, 401);
  assert.equal((await speakCall(t, 'hi', 'https://evil.example')).status, 403);
  assert.equal((await speakCall(await token('shop'), 'hi')).status, 404, 'voice is off for this agent');
  assert.equal((await transcribeCall(t, new Uint8Array([1]), 'text/html')).status, 415);
  assert.equal((await transcribeCall(t, new Uint8Array(0))).status, 400);
  assert.equal((await transcribeCall(t, new Uint8Array(1_000_001))).status, 413);
  assert.equal((await speakCall(t, '')).status, 400);
  assert.equal((await speakCall(t, 'x'.repeat(801))).status, 400);
  assert.equal((await speakCall(t, 42)).status, 400);
  assert.equal(llmRequests.length, 0, 'nothing reached the provider');
});

test('voice: a chat can speak only so often a minute, and the agent\'s daily cap stops it', async () => {
  reply = audioReply;
  const t = await token('talk');
  const codes: number[] = [];
  for (let i = 0; i < 22; i++) codes.push((await speakCall(t, 'hi')).status);
  assert.equal(codes.filter((c) => c === 200).length, 20);
  assert.deepEqual(codes.slice(20), [429, 429]);

  const capped = await token('talkcap'); // daily_token_cap 2: three KB of audio uses it up
  reply = (_b, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"text":"ok"}');
  assert.equal((await transcribeCall(capped, new Uint8Array(3000))).status, 200);
  assert.equal((await transcribeCall(capped, new Uint8Array(10))).status, 429);
  assert.ok(logs.some((l) => l.event === 'daily_token_cap' && l.agent === 'talkcap'));
});

test('voice: a provider failure becomes a plain 502 without the provider\'s message', async () => {
  const t = await token('talk');
  reply = (_b, res) => res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":{"message":"secret-model-name exploded"}}');
  const res = await speakCall(t, 'hi');
  assert.equal(res.status, 502);
  assert.ok(!(await res.text()).includes('secret-model-name'));
  assert.ok(logs.some((l) => l.event === 'voice_error'));
});

test('pickCandidates ranks by overlap with the question', async () => {
  const agents = await loadAgents(join(new URL('../agents', import.meta.url).pathname));
  const demo = agents.get('demo')!;
  const other = { ...demo.journeys.get('import-contacts')!, journey_id: 'send-campaign', title: 'Send a campaign', intents: ['send newsletter'], description: '' };
  const ranked = pickCandidates([other, ...demo.journeys.values()], 'How do I import my contacts?');
  assert.equal(ranked[0].journey_id, 'import-contacts');
  assert.ok(systemPrompt(demo, ranked).startsWith('# Who you are'));
});

test('systemPrompt gives the model each candidate\'s steps as data, after the platform rules, trimmed', async () => {
  const agents = await loadAgents(join(new URL('../agents', import.meta.url).pathname));
  const demo = agents.get('demo')!;
  const base = demo.journeys.get('import-contacts')!;
  const long = { ...base, steps: Array.from({ length: 20 }, (_, i) => ({ ...base.steps[0], narration: `Step text ${i} ${'x'.repeat(300)}` })) };
  const prompt = systemPrompt(demo, [base, long]);
  assert.ok(prompt.includes(base.steps[0].narration), 'real narration is in the prompt');
  assert.ok(prompt.indexOf('## Platform rules') < prompt.indexOf('Walkthroughs you can offer (data)'), 'steps come after the rules');
  assert.ok(prompt.includes('Step text 14') && !prompt.includes('Step text 15'), 'at most 15 steps per walkthrough');
  assert.ok(!prompt.includes('x'.repeat(201)), 'each step is trimmed');
});

test('offerable: switched-off walkthroughs are never offered; "this page only" keeps those starting on the page', async () => {
  const agents = await loadAgents(join(new URL('../agents', import.meta.url).pathname));
  const demo = agents.get('demo')!;
  const base = demo.journeys.get('import-contacts')!;
  const onPricing = { ...base, journey_id: 'pricing', steps: base.steps.map((s) => ({ ...s, url_pattern: '/pricing' })) };
  const agent = { ...demo, journeys: new Map([[base.journey_id, base], ['pricing', onPricing]]) };
  const ids = (path?: string) => offerable(agent, path).map((j) => j.journey_id);
  assert.deepEqual(ids('/pricing'), ['import-contacts', 'pricing']);
  agent.capabilities = { off_journeys: ['import-contacts'], this_page_only: false, default_mode: 'guide' };
  assert.deepEqual(ids('/'), ['pricing']);
  agent.capabilities = { off_journeys: [], this_page_only: true, default_mode: 'guide' };
  assert.deepEqual(ids('/'), ['import-contacts'], 'the demo journey starts on any page ("*")');
  assert.deepEqual(ids('/pricing'), ['import-contacts', 'pricing']);
  assert.deepEqual(ids(), ['import-contacts', 'pricing'], 'no page (test chat): no page filter');
});

test('login: the rate limit uses the address the server trusts, wrong passwords are refused', async () => {
  const { app, url } = await adminApp({ agents: new Map() });
  const signIn = (password: string, ip = '10.9.9.9') => fetch(`${url}/api/auth/sign-in/email`, {
    method: 'POST', headers: { origin: SITE, 'content-type': 'application/json', 'x-real-ip': ip },
    body: JSON.stringify({ email: 'nobody@example.test', password }),
  });
  try {
    assert.equal((await signIn('wrong password 1')).status, 401);
    await signIn('wrong password 2');
    await signIn('wrong password 3');
    assert.equal((await signIn('wrong password 4')).status, 429, 'four tries in 10 s from one address');
    assert.equal((await signIn('wrong password 5', '10.9.9.10')).status, 401, 'another address has its own limit');
  } finally {
    app.close();
  }
});
