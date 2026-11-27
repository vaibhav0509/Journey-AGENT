// Starts the API: `npm run server` (reads .env).
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { loadLlmConfig } from '@journey-agent/llm';
import { loadAgents } from './agents.ts';
import { migrate } from './migrate.ts';
import { createApp } from './server.ts';
import { memoryStore, postgresStore } from './store.ts';

try {
  const llm = loadLlmConfig();
  const agentFiles = await loadAgents(process.env.AGENTS_DIR ?? resolve(import.meta.dirname, '../agents'));
  const port = Number(process.env.PORT ?? 8787);
  // Optional: without a build (`npm run build`) the API runs and /widget.js is a 404.
  const widgetJs = await readFile(resolve(import.meta.dirname, '../../../packages/widget/dist/widget.js'), 'utf8').catch(() => undefined);
  // Empty counts as unset, so tests and dev runs can switch the database off.
  const databaseUrl = process.env.DATABASE_URL || undefined;
  for (const name of ['DATABASE_URL', 'DATABASE_URL_UNPOOLED']) {
    // pg reads a non-URL as a path under "postgres://base" and fails with "ENOTFOUND base"; say what is wrong instead. Never print the value: it holds the password.
    const value = process.env[name];
    if (value && !/^postgres(ql)?:\/\/\S+$/.test(value)) throw new Error(`${name} must be only a postgresql://… connection string (no quotes, no "psql", no "${name}=")`);
  }
  if (databaseUrl) {
    const applied = await migrate(process.env.DATABASE_URL_UNPOOLED || databaseUrl);
    if (applied.length) console.log(`Migrations applied: ${applied.join(', ')}`);
  }
  const store = databaseUrl ? postgresStore(databaseUrl) : memoryStore();
  // Folders seed the store; after that the dashboard's edits win.
  await store.seedAgents(agentFiles);
  const agents = await store.loadAgents();
  const adminToken = process.env.ADMIN_TOKEN || undefined;
  if (adminToken && adminToken.length < 32) throw new Error('ADMIN_TOKEN must be at least 32 characters (e.g. `openssl rand -hex 32`)');
  const dashboardDir = resolve(import.meta.dirname, '../../dashboard/dist');
  const dashboard = new Map<string, Buffer>();
  const files = await readdir(dashboardDir, { recursive: true, withFileTypes: true }).catch(() => []);
  for (const f of files) if (f.isFile()) dashboard.set(relative(dashboardDir, join(f.parentPath, f.name)), await readFile(join(f.parentPath, f.name)));
  createApp({ agents, llm, store, widgetJs, adminToken, dashboard: dashboard.size ? dashboard : undefined, trustProxy: process.env.TRUST_PROXY === '1', sandboxAllowLocal: process.env.SANDBOX_ALLOW_LOCAL === '1' }).listen(port, () => {
    console.log(`API on http://localhost:${port} · model ${llm.model} · agents: ${[...agents.keys()].join(', ') || 'none'} · store: ${databaseUrl ? 'postgres' : 'memory'} · dashboard: ${adminToken && dashboard.size ? `/dashboard` : 'off'}`);
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
