import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hiddenOn } from './chat.ts';

test('hidden pages: exact paths, and /* for a page and everything under it', () => {
  const pages = ['/checkout', '/billing/*'];
  for (const path of ['/checkout', '/billing', '/billing/', '/billing/plan/2']) assert.equal(hiddenOn(pages, path), true, path);
  for (const path of ['/', '/checkout/done', '/billings', '/about']) assert.equal(hiddenOn(pages, path), false, path);
});
