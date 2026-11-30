// Knowledge base (plan 5.6), the same pipeline as RAG-Assistant: extract text, split it into paragraph-aware chunks,
// embed them, then answer with hybrid search (vector similarity + keywords, merged with reciprocal rank fusion).
import { extractText } from 'unpdf';
import { hostBlocked } from './netguard.ts';

export const CHUNK_CHARS = 1000;
const OVERLAP_CHARS = 150;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;

export class KnowledgeError extends Error {}

/**
 * Paragraph-aware chunks (RAG-Assistant's "semantic" strategy): paragraphs are merged up to `size` characters;
 * a longer paragraph is cut at a sentence or line break, with `overlap` characters repeated so no fact is split in two.
 */
export function chunkText(text: string, size = CHUNK_CHARS, overlap = OVERLAP_CHARS): string[] {
  const paras = text.replace(/\r\n?/g, '\n').split(/\n\s*\n/).map((p) => p.replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
  const merged: string[] = [];
  for (const p of paras) {
    const last = merged.length - 1;
    if (last >= 0 && merged[last].length + p.length + 2 <= size) merged[last] += `\n\n${p}`;
    else merged.push(p);
  }
  return merged.flatMap((block) => {
    if (block.length <= size) return [block];
    const parts: string[] = [];
    for (let start = 0; start < block.length; ) {
      let end = Math.min(start + size, block.length);
      if (end < block.length) {
        const cut = Math.max(block.lastIndexOf('. ', end), block.lastIndexOf('\n', end));
        if (cut > start + size / 2) end = cut + 1;
      }
      parts.push(block.slice(start, end).trim());
      if (end >= block.length) break;
      start = end - overlap;
    }
    return parts;
  }).filter((c) => c.length >= 20);
}

/** Text of an uploaded file: PDF, plain text or Markdown. */
export async function fileText(name: string, data: Buffer): Promise<string> {
  const ext = name.toLowerCase().slice(name.lastIndexOf('.'));
  if (ext === '.pdf') {
    try {
      return (await extractText(new Uint8Array(data), { mergePages: true })).text;
    } catch {
      throw new KnowledgeError('This PDF could not be read. Is it a scanned image or password-protected?');
    }
  }
  if (['.txt', '.md', '.markdown'].includes(ext)) return data.toString('utf8');
  throw new KnowledgeError('Upload a PDF, TXT or Markdown file');
}

/** The readable text of an HTML page. shortcut: tag stripping, no layout detection; menus and footers come along. */
export function htmlText(html: string): { title: string; text: string } {
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').trim();
  const text = html
    .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/section|\/article|\/tr|\/header|\/footer)\b[^>]*>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ');
  return { title, text: decode(text).replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*/g, '\n\n').trim() };
}

function decode(s: string) {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e: string) =>
    e[0] === '#' ? String.fromCodePoint(Number.parseInt(e.slice(e[1] === 'x' || e[1] === 'X' ? 2 : 1), e[1] === 'x' || e[1] === 'X' ? 16 : 10) || 32) : (named[e.toLowerCase()] ?? m));
}

/**
 * Fetches one public web page. Same SSRF rule as the sandbox (netguard.ts): every hop, redirects included,
 * must resolve to a public address. shortcut: the address is checked, then fetch resolves it again; a DNS answer
 * that changes in between (rebinding) is not caught; pin the address with a custom lookup if that matters.
 */
export async function fetchPage(address: string, allowLocal = false): Promise<{ url: string; title: string; text: string }> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new KnowledgeError('Enter a full address, like https://www.example.com/pricing');
  }
  for (let hop = 0; hop < 5; hop++) {
    if (!/^https?:$/.test(url.protocol)) throw new KnowledgeError('Only http and https pages can be added');
    if (!allowLocal && (await hostBlocked(url.hostname))) throw new KnowledgeError('That address is not a public website');
    let res: Response;
    try {
      res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { 'user-agent': 'JourneyAgent/1 (knowledge import)', accept: 'text/html,text/plain' } });
    } catch {
      throw new KnowledgeError('The page did not respond');
    }
    const next = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && next) {
      url = new URL(next, url);
      continue;
    }
    if (!res.ok) throw new KnowledgeError(`The page answered HTTP ${res.status}`);
    const type = res.headers.get('content-type') ?? '';
    if (!/text\/(html|plain)|application\/xhtml/.test(type)) throw new KnowledgeError('That address is not a web page (try uploading the file instead)');
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length > MAX_PAGE_BYTES) throw new KnowledgeError('That page is too large (2 MB at most)');
    const raw = body.toString('utf8');
    const page = type.includes('plain') ? { title: '', text: raw } : htmlText(raw);
    return { url: url.href, title: page.title || url.hostname + url.pathname, text: page.text };
  }
  throw new KnowledgeError('Too many redirects');
}

/** Lowercase words of a question, for the keyword half of the search. */
export function searchWords(text: string): string[] {
  return [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])].slice(0, 30);
}

/** Reciprocal rank fusion: items ranked high by either list come first (k = 60, as in RAG-Assistant). */
export function rrf<T>(rankings: T[][], k = 60): T[] {
  const score = new Map<T, number>();
  for (const list of rankings) list.forEach((item, rank) => score.set(item, (score.get(item) ?? 0) + 1 / (k + rank + 1)));
  return [...score.keys()].sort((a, b) => score.get(b)! - score.get(a)!);
}

export function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length) return -1;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
