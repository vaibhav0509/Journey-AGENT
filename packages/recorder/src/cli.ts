// npm run record -- <url> --agent <id> --journey <journey-id> [--title "..."] [--intents "a, b"]
// npm run replay -- --agent <id> --journey <journey-id> [--published] [--publish] [--headed]
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { parseJourney, type JourneyVersion } from '@journey-agent/step-format';
import { Recording } from './record.ts';
import { passed, prepareReplay, replayJourney } from './replay.ts';

const AGENTS = new URL('../../../apps/server/agents/', import.meta.url);
const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const paths = (agent: string, journey: string) => ({
  draft: new URL(`${agent}/drafts/${journey}.json`, AGENTS),
  published: new URL(`${agent}/journeys/${journey}.json`, AGENTS),
});
const readJourney = async (file: URL) => parseJourney(JSON.parse(await readFile(file, 'utf8')));
const exists = (file: URL) => readFile(file).then(() => true, () => false);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function record(args: string[]) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: { agent: { type: 'string' }, journey: { type: 'string' }, title: { type: 'string' }, intents: { type: 'string' } },
  });
  const [url] = positionals;
  const { agent, journey } = values;
  if (!url || !agent || !journey) fail('Usage: npm run record -- <url> --agent <id> --journey <journey-id> [--title "..."] [--intents "a, b"]');
  if (!/^https?:\/\//.test(url)) fail('The URL must start with http:// or https://');
  if (!ID.test(journey)) fail('--journey must be lowercase letters, digits and dashes');
  if (!(await exists(new URL(`${agent}/agent.json`, AGENTS)))) fail(`No agent "${agent}" in apps/server/agents/`);
  const { draft, published } = paths(agent, journey);
  const previous = (await exists(published)) ? await readJourney(published) : null;

  const recording = new Recording({
    journeyId: journey,
    title: values.title ?? previous?.title ?? journey.replace(/-/g, ' '),
    intents: values.intents?.split(',').map((s) => s.trim()).filter(Boolean) ?? previous?.intents,
    startUrl: url,
    previousVersion: previous?.version,
  });
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ viewport: null });
  await recording.attach(context);
  const page = await context.newPage();
  await page.goto(url);
  console.log('Recording. Use a test account, never one with real customer data.');
  console.log('Click through the task in the browser, then press Finish in the recording bar (or close the window).');
  await Promise.race([recording.finished, new Promise((r) => browser.on('disconnected', r))]);
  await browser.close().catch(() => {});

  if (!recording.steps.length) return console.log('No steps recorded; nothing saved.');
  const result = recording.draft();
  await mkdir(new URL('.', draft), { recursive: true });
  await writeFile(draft, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`\nSaved draft v${result.version} with ${result.steps.length} steps: ${draft.pathname}`);
  for (const s of result.steps) {
    const flags = [s.destructive && 'DESTRUCTIVE (never performed by the widget)', recording.notUnique.has(s.id) && 'selector not unique: check it'].filter(Boolean);
    console.log(`  ${s.id}  ${s.narration}  ${s.selector}${flags.length ? `  ← ${flags.join('; ')}` : ''}`);
  }
  console.log(`\nNext: edit narrations, intents and destructive flags in the draft, then\n  npm run replay -- --agent ${agent} --journey ${journey}\nand add --publish once it passes.`);
}

async function replay(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      agent: { type: 'string' }, journey: { type: 'string' },
      published: { type: 'boolean', default: false }, publish: { type: 'boolean', default: false }, headed: { type: 'boolean', default: false },
    },
  });
  const { agent, journey } = values;
  if (!agent || !journey) fail('Usage: npm run replay -- --agent <id> --journey <journey-id> [--published] [--publish] [--headed]');
  if (values.published && values.publish) fail('--publish only applies to drafts');
  const { draft, published } = paths(agent, journey);
  const file = values.published ? published : draft;
  if (!(await exists(file))) fail(`Not found: ${file.pathname}`);
  const target: JourneyVersion = await readJourney(file);
  if (!target.start_url) fail('This journey has no start_url; add the page it starts on (a full http(s) URL).');

  const browser = await chromium.launch({ headless: !values.headed });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await prepareReplay(context);
  const results = await replayJourney(await context.newPage(), target, target.start_url);
  await browser.close();

  console.log(`Replay of ${values.published ? 'published' : 'draft'} "${target.title}" v${target.version} from ${target.start_url}`);
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.id}  ${r.narration}  [${r.matched}, ${r.ms} ms]${r.note ? `  ${r.note}` : ''}`);
  const skipped = target.steps.length - results.length;
  if (skipped) console.log(`  … ${skipped} later step(s) not run`);
  if (!passed(target, results)) {
    process.exitCode = 1;
    return console.log(values.publish ? '\nNot published: fix the failing step and replay again.' : '\nReplay failed.');
  }
  console.log('\nAll steps passed.');
  if (values.publish) {
    await writeFile(published, `${JSON.stringify(target, null, 2)}\n`);
    await rm(draft);
    console.log(`Published v${target.version}: ${published.pathname}\nRestart the API (npm run dev does it automatically) to serve it.`);
  }
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'record') await record(rest);
else if (command === 'replay') await replay(rest);
else fail('Commands: record, replay');
