import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forPage, hiddenOn } from './chat.ts';

test('hidden pages: exact paths, and /* for a page and everything under it', () => {
  const pages = ['/checkout', '/billing/*'];
  for (const path of ['/checkout', '/billing', '/billing/', '/billing/plan/2']) assert.equal(hiddenOn(pages, path), true, path);
  for (const path of ['/', '/checkout/done', '/billings', '/about']) assert.equal(hiddenOn(pages, path), false, path);
});

test('forPage: the first matching page entry, else the defaults', () => {
  const c = {
    starters: ['Hi'], suggestions: ['Help'], checklist: { title: '', items: [] },
    pages: [{ path: '/pricing', starters: ['Plans?'], suggestions: [] }, { path: '/docs/*', starters: ['Docs'], suggestions: ['Search'] }],
  };
  assert.deepEqual(forPage(c, '/pricing').starters, ['Plans?']);
  assert.deepEqual(forPage(c, '/docs/api').suggestions, ['Search']);
  assert.deepEqual(forPage(c, '/').starters, ['Hi']);
});
