// Dev server for the demo site; also serves the built widget at /widget.js.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';

const root = resolve(import.meta.dirname, '../apps/demo-site');
const widget = resolve(import.meta.dirname, '../packages/widget/dist/widget.js');
const port = Number(process.env.PORT ?? 4173);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css' };

createServer(async (req, res) => {
  let file;
  try {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    file = path === '/widget.js' ? widget : resolve(join(root, path === '/' ? 'index.html' : path));
  } catch {
    return res.writeHead(400).end('Bad request');
  }
  if (file !== widget && !file.startsWith(root + sep)) return res.writeHead(403).end('Forbidden');
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
  } catch {
    res.writeHead(404).end(file === widget ? 'Widget not built: run npm run build' : 'Not found');
  }
}).listen(port, () => console.log(`Demo site: http://localhost:${port}`));
