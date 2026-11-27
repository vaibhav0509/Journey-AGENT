// Same checks for both stores. Postgres runs only with TEST_DATABASE_URL (use a throwaway Neon branch, never production).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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

test('migrations run once', { skip: !pgUrl && 'set TEST_DATABASE_URL' }, async () => {
  await migrate(pgUrl!);
  assert.deepEqual(await migrate(pgUrl!), []);
});
