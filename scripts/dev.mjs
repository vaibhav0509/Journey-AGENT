// Runs the demo site (:4173) and the API (:8787, restarts when its code or agent files change).
// `--mock` also runs the fake model (:4174) and points the API at it, so no .env is needed.
import { spawn } from 'node:child_process';

const mock = process.argv.includes('--mock');
const run = (args, env = {}) => spawn(process.execPath, args, { stdio: 'inherit', env: { ...process.env, ...env } });

const children = [run(['scripts/serve.mjs'])];
if (mock) children.push(run(['scripts/mock-llm.mjs']));
children.push(
  run(
    ['--watch-path=apps/server/src', '--watch-path=apps/server/agents', ...(mock ? [] : ['--env-file-if-exists=.env']), 'apps/server/src/main.ts'],
    mock ? { LLM_BASE_URL: 'http://localhost:4174/v1', LLM_API_KEY: '', LLM_MODEL: 'mock', EMBEDDING_MODEL: 'mock-embed' } : {},
  ),
);
const stop = () => children.forEach((c) => c.kill());
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
