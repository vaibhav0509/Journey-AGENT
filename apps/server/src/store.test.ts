// Same checks for both stores. Postgres runs only with TEST_DATABASE_URL (use a throwaway Neon branch, never production).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { parseJourney } from '@journey-agent/step-format';
import { parseAgent } from './agents.ts';
import { migrate } from './migrate.ts';
import { memoryStore, postgresStore, type Store } from './store.ts';

const pgUrl = process.env.TEST_DATABASE_URL;

for (const [name, make] of [
  ['memory', async () => memoryStore()],
  ['postgres', async () => (await migrate(pgUrl!), postgresStore(pgUrl!))],
] as const) {
  test(`${name} store: sessions, lock, turns, expiry, token totals`, { skip: name === 'postgres' && !pgUrl && 'set TEST_DATABASE_URL' }, async () => {
    const store: Store = await make();
    try {
      const token = randomUUID();
      const t = Date.now();
      assert.equal(await store.createSession(token, { agentId: 'a', origin: 'https://x.test', expiresAt: t + 60_000, turns: [] }), true);
      assert.deepEqual(await store.getSession(token, t), { agentId: 'a', origin: 'https://x.test', expiresAt: t + 60_000, turns: [] });
      assert.equal(await store.getSession(token, t + 61_000), undefined, 'expired');
      assert.equal(await store.getSession(randomUUID(), t), undefined, 'unknown');

      assert.equal(await store.lockSession(token, t + 120_000), true);
      assert.equal(await store.lockSession(token, t + 120_000), false, 'one reply at a time');
      const turn = [{ role: 'user' as const, content: 'hi' }, { role: 'assistant' as const, content: 'hello' }];
      await store.unlockSession(token, turn);
      await store.unlockSession(token);
      const s = await store.getSession(token, t);
      assert.deepEqual(s?.turns, [turn]);
      assert.equal(s?.expiresAt, t + 120_000, 'lock extends the session');
      assert.equal(await store.lockSession(token, t + 120_000), true, 'unlocked again');

      // Monitor: chats listed newest first with a public id (never the token), progress per walkthrough.
      const monitored = `agent-${randomUUID()}`;
      const later = randomUUID();
      await store.createSession(randomUUID(), { agentId: monitored, origin: 'https://x.test', expiresAt: t + 60_000, turns: [] });
      await new Promise((r) => setTimeout(r, 5));
      await store.createSession(later, { agentId: monitored, origin: 'https://x.test', expiresAt: t + 60_000, turns: [] });
      await store.saveProgress(later, 'contact', { status: 'step', step: 1, total: 3, at: t });
      await store.saveProgress(later, 'contact', { status: 'done', step: 3, total: 3, at: t });
      const chats = await store.listChats(monitored, 10);
      assert.equal(chats.length, 2);
      assert.deepEqual(chats[0].progress, { contact: { status: 'done', step: 3, total: 3, at: t } }, 'newest first, latest event wins');
      assert.ok(chats.every((c) => c.id && !JSON.stringify(c).includes(later)), 'no token in the listing');
      assert.equal((await store.listChats(monitored, 1)).length, 1);

      const agent = `agent-${randomUUID()}`;
      assert.equal(await store.tokensUsed(agent, '2026-11-27'), 0);
      await store.addTokens(agent, '2026-11-27', 100);
      await store.addTokens(agent, '2026-11-27', 50);
      await store.addTokens(agent, '2026-11-28', 7);
      assert.equal(await store.tokensUsed(agent, '2026-11-27'), 150);
      assert.equal(await store.tokensUsed(agent, '2026-11-28'), 7);
    } finally {
      await store.close();
    }
  });
}

for (const [name, make] of [
  ['memory', async () => memoryStore()],
  ['postgres', async () => (await migrate(pgUrl!), postgresStore(pgUrl!))],
] as const) {
  test(`${name} store: agents seed once, then saves win`, { skip: name === 'postgres' && !pgUrl && 'set TEST_DATABASE_URL' }, async () => {
    const store: Store = await make();
    try {
      const id = `t-${randomUUID().slice(0, 8)}`;
      const journey = parseJourney(JSON.parse(await readFile(new URL('../agents/demo/journeys/import-contacts.json', import.meta.url), 'utf8')));
      const agent = parseAgent(id, { name: 'Test', enabled: true, allowed_domains: ['x.test'], system_md: 'Be nice.' });
      agent.journeys.set(journey.journey_id, journey);
      await store.seedAgents(new Map([[id, agent]]));
      assert.equal((await store.loadAgents()).get(id)?.systemMd, 'Be nice.');

      await store.saveAgent({ ...agent, systemMd: 'Be brief.' });
      await store.seedAgents(new Map([[id, agent]])); // a redeploy must not undo the dashboard's edit
      const loaded = (await store.loadAgents()).get(id)!;
      assert.equal(loaded.systemMd, 'Be brief.');
      assert.deepEqual([...loaded.journeys.keys()], ['import-contacts']);

      await store.saveJourney(id, { ...journey, title: 'Edited' });
      assert.equal((await store.loadAgents()).get(id)!.journeys.get('import-contacts')!.title, 'Edited');
      await store.seedAgents(new Map([[id, agent]])); // same version: the dashboard's edit stays
      assert.equal((await store.loadAgents()).get(id)!.journeys.get('import-contacts')!.title, 'Edited');
      const newer = { ...agent, journeys: new Map([['import-contacts', { ...journey, version: journey.version + 1, title: 'From file' }]]) };
      await store.seedAgents(new Map([[id, newer]])); // higher version in the file: it replaces the stored one
      assert.equal((await store.loadAgents()).get(id)!.journeys.get('import-contacts')!.title, 'From file');
      const shot = { image: 'abc', box: { x: 1, y: 2, width: 3, height: 4 } };
      await store.saveScreenshots(id, 'import-contacts', { k1: shot });
      await store.saveScreenshots(id, 'import-contacts', { k2: shot }); // replaces, never merges
      assert.deepEqual(await store.getScreenshots(id, 'import-contacts'), { k2: shot });
      await store.deleteJourney(id, 'import-contacts');
      assert.equal((await store.loadAgents()).get(id)!.journeys.size, 0);
      assert.deepEqual(await store.getScreenshots(id, 'import-contacts'), {}, 'deleted with the journey');
    } finally {
      await store.close();
    }
  });
}

for (const [name, make] of [
  ['memory', async () => memoryStore()],
  ['postgres', async () => (await migrate(pgUrl!), postgresStore(pgUrl!))],
] as const) {
  test(`${name} store: one workspace per user, and an agent keeps its owner`, { skip: name === 'postgres' && !pgUrl && 'set TEST_DATABASE_URL' }, async () => {
    const store: Store = await make();
    const userId = `u-${randomUUID()}`;
    if (name === 'postgres') {
      // Better Auth creates the user row; members point at it.
      const client = new pg.Client({ connectionString: pgUrl });
      await client.connect();
      await client.query('INSERT INTO "user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, false)', [userId, 'T', `${userId}@x.test`]);
      await client.end();
    }
    try {
      assert.equal(await store.workspaceOf(userId), undefined);
      const workspace = await store.createWorkspace(userId, "T's workspace");
      assert.equal(await store.workspaceOf(userId), workspace);

      const id = `t-${randomUUID().slice(0, 8)}`;
      const agent = parseAgent(id, { name: 'Owned', enabled: true, allowed_domains: ['x.test'], system_md: 'Hi.' });
      await store.seedAgents(new Map([[id, agent]]));
      assert.equal((await store.loadAgents()).get(id)?.workspaceId, null, 'seeded agents have no owner');
      await store.saveAgent({ ...agent, workspaceId: workspace });
      assert.equal((await store.loadAgents()).get(id)?.workspaceId, workspace);
    } finally {
      await store.close();
    }
  });
}

for (const [name, make] of [
  ['memory', async () => memoryStore()],
  ['postgres', async () => (await migrate(pgUrl!), postgresStore(pgUrl!))],
] as const) {
  test(`${name} store: knowledge per agent, hybrid search, same embedding model only, delete`, { skip: name === 'postgres' && !pgUrl && 'set TEST_DATABASE_URL' }, async () => {
    const store: Store = await make();
    const [a, b] = [`k-${randomUUID().slice(0, 8)}`, `k-${randomUUID().slice(0, 8)}`];
    for (const id of [a, b]) await store.seedAgents(new Map([[id, parseAgent(id, { name: id, enabled: true, allowed_domains: ['x.test'], system_md: 'Hi.' })]]));
    const source = (title: string, model = 'emb') => ({ title, kind: 'text' as const, url: null, chars: 10, model });
    try {
      const refunds = await store.addKnowledge(a, source('Refunds'), [
        { text: 'Refunds take five working days.', embedding: [1, 0, 0] },
        { text: 'Gift cards cannot be refunded.', embedding: [0.7, 0.7, 0] },
      ]);
      await store.addKnowledge(a, source('Shipping'), [{ text: 'Parcels ship from Lyon.', embedding: [0, 0, 1] }]);
      await store.addKnowledge(a, source('Old model', 'other'), [{ text: 'Refunds were instant before 2020.', embedding: [1, 0] }]);
      await store.addKnowledge(b, source('Other agent'), [{ text: 'Refunds are never possible here.', embedding: [1, 0, 0] }]);

      assert.deepEqual((await store.listKnowledge(a)).map((s) => [s.title, s.chunks]), [['Old model', 1], ['Shipping', 1], ['Refunds', 2]]);
      // Vector and keywords agree on the first refunds chunk; another agent's and another model's chunks never show.
      const found = await store.searchKnowledge(a, 'emb', 'How long do refunds take?', [1, 0, 0], 5);
      assert.equal(found[0].text, 'Refunds take five working days.');
      assert.deepEqual(found[0], { sourceId: refunds.id, title: 'Refunds', url: null, text: 'Refunds take five working days.' });
      assert.ok(found.every((p) => p.title !== 'Other agent' && p.title !== 'Old model'));
      // Keywords alone still find a chunk whose vector is far away.
      assert.ok((await store.searchKnowledge(a, 'emb', 'Lyon', [1, 0, 0], 5)).some((p) => p.text === 'Parcels ship from Lyon.'));
      assert.equal((await store.searchKnowledge(a, 'emb', 'refunds', [1, 0, 0], 1)).length, 1, 'limit');

      assert.equal(await store.deleteKnowledge(b, refunds.id), false, 'only the owning agent');
      assert.equal(await store.deleteKnowledge(a, refunds.id), true);
      assert.deepEqual((await store.searchKnowledge(a, 'emb', 'refunds', [1, 0, 0], 5)).map((p) => p.title), ['Shipping']);
    } finally {
      await store.close();
    }
  });
}

test('migrations run once', { skip: !pgUrl && 'set TEST_DATABASE_URL' }, async () => {
  await migrate(pgUrl!);
  assert.deepEqual(await migrate(pgUrl!), []);
});
