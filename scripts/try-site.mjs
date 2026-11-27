// Opens a real website in Chrome with the widget injected and a local API behind it,
// to try an agent on a site before it embeds the script. Nothing changes on the site itself.
// Usage: npm run try -- <url> --agent <id> [--position left|right] [--mock]
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { agent: { type: 'string' }, position: { type: 'string', default: 'right' }, mock: { type: 'boolean', default: false } },
});
const url = positionals[0];
if (!url || !values.agent) {
  console.error('Usage: npm run try -- <url> --agent <id> [--position left|right] [--mock]');
  process.exit(1);
}
const api = 'http://localhost:8787';
const healthy = () => fetch(`${api}/health`).then((r) => r.ok, () => false);

const children = [];
if (!(await healthy())) {
  const run = (args, env = {}) => children.push(spawn(process.execPath, args, { stdio: 'inherit', env: { ...process.env, ...env } }));
  if (values.mock) run(['scripts/mock-llm.mjs']);
  run(
    [...(values.mock ? [] : ['--env-file-if-exists=.env']), 'apps/server/src/main.ts'],
    values.mock ? { LLM_BASE_URL: 'http://localhost:4174/v1', LLM_API_KEY: '', LLM_MODEL: 'mock' } : {},
  );
  for (let i = 0; i < 50 && !(await healthy()); i++) await new Promise((r) => setTimeout(r, 200));
  if (!(await healthy())) {
    children.forEach((c) => c.kill());
    console.error('The API did not start; see the message above.');
    process.exit(1);
  }
}

const widget = await readFile(new URL('../packages/widget/dist/widget.js', import.meta.url), 'utf8');
const config = { api, agent: values.agent, position: values.position };
const browser = await chromium.launch({ headless: false });
const context = await browser.newContext({ viewport: null });
// Chrome blocks public sites from calling localhost unless the visitor allows it; allow it for this site only.
await context.grantPermissions(['local-network-access'], { origin: new URL(url).origin });
// Runs on every page load of the tab, top frame only, like a script tag in <head> would.
await context.addInitScript({ content: `if (window.top === window && /^https?:$/.test(location.protocol)) { window.JourneyAgentConfig = ${JSON.stringify(config)};\n${widget}\n}` });
const page = await context.newPage();
page.on('console', (m) => m.text().includes('[journey-agent]') && console.log(m.text()));
await page.goto(url);
console.log(`Opened ${url} with agent "${values.agent}". Close the browser window to stop.`);

browser.on('disconnected', () => {
  children.forEach((c) => c.kill());
  process.exit(0);
});
