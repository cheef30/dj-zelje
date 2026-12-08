// tests/sbtest.mjs — pomoćnici za testove nad TEST Supabase projektom (nikad produkcija).
// Čita SUPABASE_TEST_* iz .env.local; tajne se nikad ne ispisuju.
import { loadEnv, target, runSql } from '../supabase/sql.mjs';

export function testEnv() {
  const env = loadEnv();
  const t = target(true);
  if (!t.url || !t.key) throw new Error('Nedostaju SUPABASE_TEST_URL i SUPABASE_TEST_PUBLISHABLE_KEY u .env.local.');
  if (env.SUPABASE_PROJECT_REF && env.SUPABASE_PROJECT_REF === t.ref) throw new Error('TEST projekat je isti kao produkcija. Prekidam.');
  return t;
}

/** SQL kao vlasnik baze (Management API), samo na test projektu. */
export function sql(query) {
  testEnv();
  return runSql(query, { test: true });
}

async function authCall(t, path, body, token) {
  const res = await fetch(`${t.url}/auth/v1/${path}`, {
    method: 'POST',
    headers: { apikey: t.key, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

/** Klijent jednog korisnika: { uid, token, rpc(fn,args), select(table, query), insert, update, del }. */
export function asUser(t, token, uid) {
  const headers = { apikey: t.key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const rest = async (method, path, body, extra = {}) => {
    const res = await fetch(`${t.url}/rest/v1/${path}`, { method, headers: { ...headers, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (e) {
      data = text;
    }
    return { status: res.status, data, ok: res.ok };
  };
  return {
    uid,
    token,
    rpc: (fn, args) => rest('POST', `rpc/${fn}`, args || {}),
    select: (table, q = 'select=*') => rest('GET', `${table}?${q}`),
    insert: (table, row) => rest('POST', table, row, { Prefer: 'return=representation' }),
    update: (table, q, patch) => rest('PATCH', `${table}?${q}`, patch, { Prefer: 'return=representation' }),
    del: (table, q) => rest('DELETE', `${table}?${q}`, undefined, { Prefer: 'return=representation' }),
  };
}

/** Novi anonimni gost. */
export async function anonUser() {
  const t = testEnv();
  const r = await authCall(t, 'signup', {});
  if (!r.data || !r.data.access_token) throw new Error(`Anonimna prijava nije uspela (${r.status}). Uključi „Anonymous sign-ins” na test projektu.`);
  return asUser(t, r.data.access_token, r.data.user.id);
}

/** Prijava mejlom i lozinkom. */
export async function passwordUser(email, password) {
  const t = testEnv();
  const r = await authCall(t, 'token?grant_type=password', { email, password });
  if (!r.data || !r.data.access_token) throw new Error(`Prijava ${email} nije uspela (${r.status}).`);
  return asUser(t, r.data.access_token, r.data.user.id);
}

/** Bez prijave (samo publishable ključ). */
export function noUser() {
  const t = testEnv();
  return asUser(t, t.key, null);
}

/** Nasumičan string (za lozinke test naloga). */
export function rnd(n = 20) {
  const a = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => a[x % a.length]).join('');
}
