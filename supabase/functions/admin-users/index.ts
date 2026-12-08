// supabase/functions/admin-users — DJ nalozi (samo super admin).
//
// Akcije (POST JSON):
//   { action: 'create', email, name, org?, role? }  → { ok, userId, password }   (lozinka se vidi samo jednom)
//   { action: 'reset', userId }                      → { ok, password }
//
// Bezbednost:
//  * pozivalac se proverava preko svog JWT-a (auth.getUser), ne sme biti anoniman i mora biti u public.super_admins;
//  * secret (service_role) ključ postoji samo u okruženju ove funkcije, nikad u pregledaču;
//  * lozinka super admina se ovde ne može menjati; svaka akcija ide u admin_audit_log.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0';

const ALLOWED_ORIGINS = new Set([
  'https://dj-zelje.vercel.app',
  'http://127.0.0.1:8080',
  'http://127.0.0.1:8090',
  'http://localhost:8080',
]);

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PASS_ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';

function secretKey(): string {
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (legacy) return legacy;
  // Novi API ključevi: JSON objekat { ime: 'sb_secret_…' }.
  const raw = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (raw) {
    try {
      const keys = JSON.parse(raw) as Record<string, string>;
      const k = keys.default || Object.values(keys)[0];
      if (k) return k;
    } catch (_e) {
      /* pada na grešku ispod */
    }
  }
  throw new Error('Nedostaje secret ključ u okruženju funkcije.');
}

function cors(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') || '';
  const h: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
  if (ALLOWED_ORIGINS.has(origin)) h['Access-Control-Allow-Origin'] = origin;
  return h;
}

function reply(req: Request, status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(req), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function randomPassword(len = 14): string {
  // Odbacivanje uzoraka (bez pristrasnosti): 54 znaka, prihvata se bajt < 216.
  const out: string[] = [];
  const limit = 256 - (256 % PASS_ALPHABET.length);
  while (out.length < len) {
    const buf = new Uint8Array(32);
    crypto.getRandomValues(buf);
    for (const b of buf) {
      if (b < limit && out.length < len) out.push(PASS_ALPHABET[b % PASS_ALPHABET.length]);
    }
  }
  return out.join('');
}

function clean(s: unknown, max: number): string {
  return typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== 'POST') return reply(req, 405, { ok: false, msg: 'Samo POST.' });

  const url = Deno.env.get('SUPABASE_URL');
  if (!url) return reply(req, 500, { ok: false, msg: 'Funkcija nije podešena.' });
  let admin;
  try {
    admin = createClient(url, secretKey(), { auth: { persistSession: false, autoRefreshToken: false } });
  } catch (_e) {
    return reply(req, 500, { ok: false, msg: 'Funkcija nije podešena.' });
  }

  // 1) Ko zove?
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return reply(req, 401, { ok: false, msg: 'Prijavi se.' });
  const { data: who, error: whoErr } = await admin.auth.getUser(token);
  const caller = who && who.user;
  if (whoErr || !caller || caller.is_anonymous) return reply(req, 401, { ok: false, msg: 'Prijavi se.' });
  const { data: sa, error: saErr } = await admin.from('super_admins').select('user_id').eq('user_id', caller.id).maybeSingle();
  if (saErr) return reply(req, 500, { ok: false, msg: 'Greška servera.' });
  if (!sa) return reply(req, 403, { ok: false, msg: 'Samo za administratora.' });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch (_e) {
    return reply(req, 400, { ok: false, msg: 'Neispravan zahtev.' });
  }
  const action = body && body.action;

  const audit = (act: string, target: string, after: unknown) =>
    admin.from('admin_audit_log').insert({ actor: caller.id, action: act, target_type: 'user', target_id: target, before: null, after });

  // 2) Novi DJ nalog
  if (action === 'create') {
    const email = clean(body.email, 254).toLowerCase();
    const name = clean(body.name, 60);
    const org = typeof body.org === 'string' && UUID_RE.test(body.org) ? body.org : null;
    const role = body.role === 'org_admin' ? 'org_admin' : 'dj';
    if (!EMAIL_RE.test(email)) return reply(req, 400, { ok: false, msg: 'Neispravan mejl.' });
    if (name.length < 2) return reply(req, 400, { ok: false, msg: 'Upiši ime (bar 2 slova).' });
    if (org) {
      const { data: o } = await admin.from('organizations').select('id,status').eq('id', org).maybeSingle();
      if (!o || o.status === 'archived') return reply(req, 400, { ok: false, msg: 'Organizacija ne postoji ili je arhivirana.' });
    }

    const password = randomPassword();
    const { data: created, error: cErr } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { name },
    });
    if (cErr || !created || !created.user) {
      const exists = cErr && /already|exists|registered/i.test(cErr.message || '');
      return reply(req, exists ? 409 : 500, { ok: false, msg: exists ? 'Nalog sa ovim mejlom već postoji.' : 'Nalog nije napravljen.' });
    }
    const uid = created.user.id;
    const { error: pErr } = await admin.from('dj_profiles').insert({ user_id: uid, display_name: name });
    if (!pErr && org) {
      const { error: mErr } = await admin.from('org_members').insert({ org_id: org, user_id: uid, role });
      if (mErr) {
        await admin.auth.admin.deleteUser(uid);
        return reply(req, 500, { ok: false, msg: 'Nalog nije napravljen (članstvo).' });
      }
    }
    if (pErr) {
      await admin.auth.admin.deleteUser(uid);
      return reply(req, 500, { ok: false, msg: 'Nalog nije napravljen (profil).' });
    }
    await audit('dj_create', uid, { name, org, role });
    return reply(req, 200, { ok: true, userId: uid, password });
  }

  // 3) Nova lozinka za DJ-a
  if (action === 'reset') {
    const uid = typeof body.userId === 'string' && UUID_RE.test(body.userId) ? body.userId : '';
    if (!uid) return reply(req, 400, { ok: false, msg: 'Neispravan nalog.' });
    const { data: prof } = await admin.from('dj_profiles').select('user_id').eq('user_id', uid).maybeSingle();
    if (!prof) return reply(req, 404, { ok: false, msg: 'DJ ne postoji.' });
    const { data: isAdmin } = await admin.from('super_admins').select('user_id').eq('user_id', uid).maybeSingle();
    if (isAdmin) return reply(req, 403, { ok: false, msg: 'Lozinka administratora se ne menja ovde.' });
    const password = randomPassword();
    const { error } = await admin.auth.admin.updateUserById(uid, { password });
    if (error) return reply(req, 500, { ok: false, msg: 'Lozinka nije promenjena.' });
    await audit('dj_password_reset', uid, null);
    return reply(req, 200, { ok: true, password });
  }

  return reply(req, 400, { ok: false, msg: 'Nepoznata akcija.' });
});
