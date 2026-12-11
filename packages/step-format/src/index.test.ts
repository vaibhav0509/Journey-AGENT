import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JourneyError, matchUrlPattern, parseJourney } from './index.ts';

const demo = JSON.parse(readFileSync(new URL('../../../apps/server/agents/demo/journeys/import-contacts.json', import.meta.url), 'utf8'));

const withStep = (patch: Record<string, unknown>) => ({ ...demo, steps: [{ ...demo.steps[0], ...patch }] });

test('the demo journey is valid and gets defaults', () => {
  const j = parseJourney(demo);
  assert.equal(j.steps.length, 4);
  assert.equal(j.steps[0].on_fail, 'stop');
  assert.deepEqual(j.steps[0].value_source, { kind: 'none' });
  assert.equal(j.steps[3].destructive, true);
});

test('destructive must be stated explicitly', () => {
  const { destructive: _, ...step } = demo.steps[0];
  assert.throws(() => parseJourney({ ...demo, steps: [step] }), /steps\[0\]\.destructive/);
});

test('goto refuses script, data and other-host URLs', () => {
  for (const url of ['javascript:alert(1)', 'data:text/html,x', '//evil.example', '/\\evil.example', 'ftp://x']) {
    assert.throws(() => parseJourney(withStep({ type: 'goto', url })), JourneyError, url);
  }
  assert.equal(parseJourney(withStep({ type: 'goto', url: '/contacts.html' })).steps[0].url, '/contacts.html');
});

test('rejects unknown step types, empty journeys and bad timeouts', () => {
  assert.throws(() => parseJourney(withStep({ type: 'eval' })), /type/);
  assert.throws(() => parseJourney({ ...demo, steps: [] }), /empty/);
  assert.throws(() => parseJourney(withStep({ timeout_ms: -1 })), /timeout_ms/);
  assert.throws(() => parseJourney(null), /journey/);
});

test('url patterns', () => {
  assert.ok(matchUrlPattern('*', '/anything'));
  assert.ok(matchUrlPattern('/contacts/*/edit', '/contacts/42/edit'));
  assert.ok(!matchUrlPattern('/contacts.html', '/contactsXhtml'));
  assert.ok(!matchUrlPattern('/contacts', '/contacts/42'));
});

test('start_click is an optional selector string', () => {
  assert.equal(parseJourney(demo).start_click, undefined);
  assert.equal(parseJourney({ ...demo, start_click: '#home' }).start_click, '#home');
  assert.throws(() => parseJourney({ ...demo, start_click: 5 }), JourneyError);
});
