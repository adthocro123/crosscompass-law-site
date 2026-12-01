// Local preview server: `npm run dev` then open http://localhost:8788
//
// - Builds the site, then rebuilds whenever src/ changes.
// - Serves dist/ with clean URLs (/about -> about.html), plus the same
//   _headers and _redirects rules production uses.
// - Runs the scheduling API (/api/availability, /api/book) with the demo
//   calendar, unless .dev.vars sets CALENDAR_PROVIDER=google with credentials.
//   (Restart after editing scheduling.config.js or .dev.vars.)

import { createServer } from 'node:http';
import { existsSync, readFileSync, watch } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../build.mjs';
import { handleAvailability, handleBook } from '../server/handlers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const PORT = Number(process.env.PORT) || 8788;

function loadEnv() {
  const env = { ...process.env };
  const file = path.join(ROOT, '.dev.vars');
  if (existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  if (!env.CALENDAR_PROVIDER) env.CALENDAR_PROVIDER = 'demo';
  return env;
}
const ENV = loadEnv();

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json',
};

function parseRules() {
  const headers = [];
  const redirects = new Map();
  try {
    let current = null;
    for (const line of readFileSync(path.join(DIST, '_headers'), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      if (!/^\s/.test(line)) { current = { pattern: line.trim(), values: [] }; headers.push(current); continue; }
      const i = line.indexOf(':');
      if (current && i > 0) current.values.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]);
    }
    for (const line of readFileSync(path.join(DIST, '_redirects'), 'utf8').split('\n')) {
      const [from, to, status] = line.trim().split(/\s+/);
      if (from && to) redirects.set(from, [to, Number(status) || 301]);
    }
  } catch { /* not built yet */ }
  return { headers, redirects };
}
let rules = { headers: [], redirects: new Map() };

const matches = (pattern, p) => (pattern.endsWith('*') ? p.startsWith(pattern.slice(0, -1)) : p === pattern);

async function resolveFile(pathname) {
  const clean = path.normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  const candidates = pathname === '/' ? ['index.html'] : path.extname(clean) ? [clean] : [`${clean}.html`, path.join(clean, 'index.html')];
  for (const c of candidates) {
    const file = path.join(DIST, c);
    if (!file.startsWith(DIST)) continue;
    try { if ((await stat(file)).isFile()) return file; } catch { /* next */ }
  }
  return null;
}

async function toRequest(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const headers = Object.entries(req.headers).filter(([, v]) => typeof v === 'string');
  return new Request(`http://localhost:${PORT}${req.url}`, {
    method: req.method,
    headers,
    body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks),
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const started = Date.now();
  try {
    if (url.pathname.startsWith('/api/')) {
      let response;
      if (url.pathname === '/api/availability' && req.method === 'GET') response = await handleAvailability(await toRequest(req), ENV);
      else if (url.pathname === '/api/book' && req.method === 'POST') response = await handleBook(await toRequest(req), ENV);
      else response = new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
      console.log(`${req.method} ${url.pathname} ${response.status} ${Date.now() - started}ms`);
      return;
    }

    const redirect = rules.redirects.get(url.pathname.replace(/\/$/, '') || '/');
    if (redirect && url.pathname !== redirect[0]) {
      res.writeHead(redirect[1], { location: redirect[0] });
      return res.end();
    }
    if (url.pathname.length > 1 && url.pathname.endsWith('.html')) {
      res.writeHead(308, { location: url.pathname.replace(/(index)?\.html$/, '') || '/' });
      return res.end();
    }

    let file = await resolveFile(url.pathname);
    let status = 200;
    if (!file) { file = path.join(DIST, '404.html'); status = 404; }
    const headers = { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' };
    for (const rule of rules.headers) if (matches(rule.pattern, url.pathname)) for (const [k, v] of rule.values) if (k.toLowerCase() !== 'cache-control') headers[k] = v;
    res.writeHead(status, headers);
    res.end(await readFile(file));
  } catch (err) {
    console.error(err);
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('Server error');
  }
});

await build();
rules = parseRules();

let timer;
watch(path.join(ROOT, 'src'), { recursive: true }, () => {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    try { await build({ quiet: true }); rules = parseRules(); console.log('Rebuilt.'); } catch (err) { console.error('Build failed:', err.message); }
  }, 120);
});

server.listen(PORT, () => {
  console.log(`\nCross + Compass preview: http://localhost:${PORT}`);
  console.log(`Scheduling calendar: ${ENV.CALENDAR_PROVIDER}${ENV.CALENDAR_PROVIDER === 'demo' ? ' (sample availability; nothing is booked for real)' : ''}\n`);
});
