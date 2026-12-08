// supabase/sql.mjs — pokreće SQL na Supabase projektu preko Management API-ja.
// Tajne čita iz .env.local i nikad ih ne ispisuje.
//
//   node supabase/sql.mjs [--test] "select 1"
//   node supabase/sql.mjs [--test] -f putanja/do/fajla.sql
//
// --test koristi SUPABASE_TEST_* promenljive (test projekat), inače produkciju.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export function loadEnv() {
  const env = {};
  const text = readFileSync(join(root, '.env.local'), 'utf8');
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return env;
}

export function target(test) {
  const env = loadEnv();
  const p = test ? 'SUPABASE_TEST_' : 'SUPABASE_';
  const ref = env[`${p}PROJECT_REF`];
  const token = (test && env.SUPABASE_TEST_ACCESS_TOKEN) || env.SUPABASE_ACCESS_TOKEN;
  if (!ref || !token) throw new Error(`Nedostaje ${p}PROJECT_REF ili access token u .env.local`);
  return {
    ref,
    token,
    url: env[`${p}URL`],
    key: env[`${p}PUBLISHABLE_KEY`],
    dbPassword: env[`${p}DB_PASSWORD`],
  };
}

export async function runSql(query, { test = false } = {}) {
  const t = target(test);
  const res = await fetch(`https://api.supabase.com/v1/projects/${t.ref}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${t.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`SQL greška (${res.status}): ${body}`);
  return body ? JSON.parse(body) : null;
}

export async function mgmt(path, { test = false, method = 'GET', body } = {}) {
  const t = target(test);
  const res = await fetch(`https://api.supabase.com/v1/projects/${t.ref}${path}`, {
    method,
    headers: { Authorization: `Bearer ${t.token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Management API ${method} ${path} (${res.status}): ${text}`);
  return text ? JSON.parse(text) : null;
}

/** Management API izvan projekta (npr. /v1/organizations). */
export async function api(path, { method = 'GET', body } = {}) {
  const env = loadEnv();
  const res = await fetch(`https://api.supabase.com${path}`, {
    method,
    headers: { Authorization: `Bearer ${env.SUPABASE_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Management API ${method} ${path} (${res.status}): ${text}`);
  return text ? JSON.parse(text) : null;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const test = args[0] === '--test';
  if (test) args.shift();
  const query = args[0] === '-f' ? readFileSync(args[1], 'utf8') : args.join(' ');
  runSql(query, { test })
    .then((r) => console.log(JSON.stringify(r, null, 1)))
    .catch((e) => {
      console.error(e.message);
      process.exit(1);
    });
}
