import { test } from 'node:test';
import assert from 'node:assert/strict';
import { citedSources } from './chat.ts';
import { chunkText, fetchPage, fileText, htmlText, KnowledgeError, rrf, searchWords } from './knowledge.ts';

/** A one-page PDF with one line of text (pdf.js rebuilds the missing xref table). */
function tinyPdf(line: string) {
  const stream = `BT /F1 12 Tf 72 720 Td (${line}) Tj ET`;
  return Buffer.from(`%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj
4 0 obj << /Length ${stream.length} >> stream
${stream}
endstream endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
trailer << /Root 1 0 R >>
%%EOF`);
}

test('chunks: short paragraphs merge, long ones split at sentences with overlap, nothing is lost', () => {
  const para = (n: number) => `Paragraph ${n} says something useful about the product.`;
  assert.deepEqual(chunkText(`${para(1)}\n\n${para(2)}`), [`${para(1)}\n\n${para(2)}`]);

  const long = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
  const chunks = chunkText(long, 300, 50);
  assert.ok(chunks.length > 3 && chunks.every((c) => c.length <= 300));
  assert.ok(chunks.every((c, i) => i === chunks.length - 1 || c.endsWith('.')), 'cut at sentence ends');
  for (let i = 0; i < 40; i++) assert.ok(chunks.some((c) => c.includes(`Sentence number ${i} is here.`)), `sentence ${i} kept whole`);
  assert.deepEqual(chunkText('tiny'), []);
});

test('files and pages become plain text', async () => {
  assert.equal((await fileText('Refunds.PDF', tinyPdf('Refunds take five working days.'))).trim(), 'Refunds take five working days.');
  assert.equal(await fileText('faq.md', Buffer.from('# FAQ\n\nYes.')), '# FAQ\n\nYes.');
  await assert.rejects(fileText('setup.exe', Buffer.from('x')), KnowledgeError);
  await assert.rejects(fileText('broken.pdf', Buffer.from('not a pdf')), /could not be read/);

  const page = htmlText('<html><head><title>FAQ &amp; help</title><style>p{}</style></head><body><nav>Menu</nav><script>alert(1)</script><h1>Returns</h1><p>Within&nbsp;30 days&#46;</p></body></html>');
  assert.equal(page.title, 'FAQ & help');
  assert.match(page.text, /Returns\n\nWithin 30 days\./);
  assert.doesNotMatch(page.text, /alert|p\{\}/);
});

test('web pages: only public http(s) addresses', async () => {
  await assert.rejects(fetchPage('http://127.0.0.1:8787/health'), /not a public website/);
  await assert.rejects(fetchPage('http://localhost/'), /not a public website/);
  await assert.rejects(fetchPage('file:///etc/passwd'), /Only http and https/);
  await assert.rejects(fetchPage('not a url'), /full address/);
});

test('search helpers: words, rank fusion, and only cited sources, once each', () => {
  assert.deepEqual(searchWords('How do I get a REFUND? refund!'), ['how', 'do', 'get', 'refund']);
  // b is second in both lists, a first in one only: b wins.
  assert.deepEqual(rrf([['a', 'b', 'c'], ['d', 'b']]), ['b', 'a', 'd', 'c']);
  const passages = [
    { sourceId: 's1', title: 'FAQ', url: null, text: '' },
    { sourceId: 's2', title: 'Pricing', url: 'https://x.test/pricing', text: '' },
    { sourceId: 's1', title: 'FAQ', url: null, text: '' },
  ];
  assert.deepEqual(citedSources('Yes [3]. It costs $5 [2][1]. See [9].', passages), [{ title: 'FAQ', url: null }, { title: 'Pricing', url: 'https://x.test/pricing' }]);
  assert.deepEqual(citedSources('No citations.', passages), []);
});
