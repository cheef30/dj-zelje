// Lokalni statički server za testove: ista pravila kao Vercel (rewrites i zaglavlja iz vercel.json).
// Pokretanje:  node tests/serve.mjs            (port 8080, produkcioni Supabase iz js/config.js)
//              node tests/serve.mjs --test     (js/config.js pokazuje na TEST projekat iz .env.local)
// Port: PORT=8090 node tests/serve.mjs
import { createServer } from 'node:http';
import { readFileSync, statSync, createReadStream } from 'node:fs';
import { join, extname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.PORT) || 8080;
const TEST = process.argv.includes('--test');
const vercel = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8'));

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

// Isto što i .vercelignore: ovo se ne objavljuje, pa ga ni lokalni server ne poslužuje.
const HIDDEN = /^\/(tests|supabase|screenshots|node_modules|\.git|\.github|\.env|package|prompt-)/;

function loadEnv() {
  const env = {};
  let text = '';
  try {
    text = readFileSync(join(ROOT, '.env.local'), 'utf8');
  } catch (e) {
    return env;
  }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return env;
}

let testConfig = null;
if (TEST) {
  const env = loadEnv();
  const url = env.SUPABASE_TEST_URL;
  const key = env.SUPABASE_TEST_PUBLISHABLE_KEY;
  if (!url || !key || !/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url) || !/^sb_publishable_/.test(key)) {
    console.error('Nedostaju SUPABASE_TEST_URL i SUPABASE_TEST_PUBLISHABLE_KEY u .env.local.');
    process.exit(1);
  }
  const src = readFileSync(join(ROOT, 'js', 'config.js'), 'utf8');
  testConfig = src.replace(/url: '[^']*',\n\s*key: '[^']*',/, `url: '${url}',\n  key: '${key}',`);
  if (testConfig === src) {
    console.error('js/config.js: ne mogu da zamenim SUPABASE adresu.');
    process.exit(1);
  }
}

/** Vercel izvor („/a/:org”, „/(.*)”) → RegExp. */
function sourceRe(src) {
  let re = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === ':') {
      const m = /^:([A-Za-z0-9_]+)/.exec(src.slice(i));
      re += '([^/]+)';
      i += m[0].length - 1;
    } else if (c === '(' || c === ')' || c === '|' || c === '*' || c === '\\') {
      re += c;
      if (c === '\\') re += src[++i];
    } else if (c === '.') {
      re += '.';
    } else {
      re += c.replace(/[$^+?{}[\]]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

const rewrites = (vercel.rewrites || []).map((r) => ({ re: sourceRe(r.source), to: r.destination }));
const headerRules = (vercel.headers || []).map((r) => ({ re: sourceRe(r.source), headers: r.headers }));

function fileFor(pathname) {
  for (const r of rewrites) if (r.re.test(pathname)) return r.to;
  if (pathname.endsWith('/')) return `${pathname}index.html`;
  return pathname;
}

const server = createServer((req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch (e) {
    res.writeHead(400).end();
    return;
  }
  for (const rule of headerRules) {
    if (rule.re.test(pathname)) for (const h of rule.headers) res.setHeader(h.key, h.value);
  }
  res.setHeader('Cache-Control', res.getHeader('Cache-Control') || 'no-cache');

  const rel = fileFor(pathname);
  if (HIDDEN.test(rel)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404');
    return;
  }
  const abs = normalize(join(ROOT, rel));
  if (!abs.startsWith(normalize(ROOT + sep)) && abs !== normalize(ROOT)) {
    res.writeHead(403).end();
    return;
  }
  if (testConfig && rel === '/js/config.js') {
    res.writeHead(200, { 'Content-Type': TYPES['.js'] }).end(testConfig);
    return;
  }
  let st;
  try {
    st = statSync(abs);
  } catch (e) {
    st = null;
  }
  if (!st || !st.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404');
    return;
  }
  res.writeHead(200, { 'Content-Type': TYPES[extname(abs).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size });
  if (req.method === 'HEAD') res.end();
  else createReadStream(abs).pipe(res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`http://127.0.0.1:${PORT}/  (${TEST ? 'TEST Supabase projekat' : 'Supabase iz js/config.js'})`);
});
