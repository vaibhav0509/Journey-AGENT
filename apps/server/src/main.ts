// Starts the API: `npm run server` (reads .env).
import { resolve } from 'node:path';
import { loadLlmConfig } from '@journey-agent/llm';
import { loadAgents } from './agents.ts';
import { createApp } from './server.ts';

try {
  const llm = loadLlmConfig();
  const agents = await loadAgents(process.env.AGENTS_DIR ?? resolve(import.meta.dirname, '../agents'));
  const port = Number(process.env.PORT ?? 8787);
  createApp({ agents, llm }).listen(port, () => {
    console.log(`API on http://localhost:${port} · model ${llm.model} · agents: ${[...agents.keys()].join(', ') || 'none'}`);
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
