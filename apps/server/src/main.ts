// Starts the API: `npm run server` (reads .env).
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadLlmConfig } from '@journey-agent/llm';
import { loadAgents } from './agents.ts';
import { migrate } from './migrate.ts';
import { createApp } from './server.ts';
import { memoryStore, postgresStore } from './store.ts';

try {
  const llm = loadLlmConfig();
  const agents = await loadAgents(process.env.AGENTS_DIR ?? resolve(import.meta.dirname, '../agents'));
  const port = Number(process.env.PORT ?? 8787);
  // Optional: without a build (`npm run build`) the API runs and /widget.js is a 404.
  const widgetJs = await readFile(resolve(import.meta.dirname, '../../../packages/widget/dist/widget.js'), 'utf8').catch(() => undefined);
  // Empty counts as unset, so tests and dev runs can switch the database off.
  const databaseUrl = process.env.DATABASE_URL || undefined;
  if (databaseUrl) {
    const applied = await migrate(process.env.DATABASE_URL_UNPOOLED || databaseUrl);
    if (applied.length) console.log(`Migrations applied: ${applied.join(', ')}`);
  }
  const store = databaseUrl ? postgresStore(databaseUrl) : memoryStore();
  createApp({ agents, llm, store, widgetJs, trustProxy: process.env.TRUST_PROXY === '1' }).listen(port, () => {
    console.log(`API on http://localhost:${port} · model ${llm.model} · agents: ${[...agents.keys()].join(', ') || 'none'} · store: ${databaseUrl ? 'postgres' : 'memory'}`);
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
