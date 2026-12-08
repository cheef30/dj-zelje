// End-to-end test (Playwright, Chromium) — ceo tok preko TEST Supabase projekta.
// Pokretanje: 1) PORT=8080 node tests/serve.mjs --test   2) node tests/e2e.mjs
// Test pravi svoje naloge, organizaciju i nastupe na test projektu i na kraju ih briše.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { testEnv, sql, rnd, passwordUser } from './sbtest.mjs';

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8080/').replace(/\/?$/, '/');
const ORIGIN = new URL(BASE).origin;
const SHOTS = process.env.SHOTS || 'screenshots';
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
mkdirSync(SHOTS, { recursive: true });

const results = [];
const consoleProblems = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Stranice koje test namerno isključi sa mreže (tada su greške učitavanja očekivane).
const offlinePages = new Set();

function watch(page, label, { allow = [] } = {}) {
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (allow.some((re) => re.test(text))) return;
    if (offlinePages.has(page) && /ERR_INTERNET_DISCONNECTED/.test(text)) return;
    consoleProblems.push(`${label}: ${text}`);
  });
  page.on('pageerror', (e) => consoleProblems.push(`${label}: pageerror ${e.message}`));
  return page;
}

async function step(name, fn) {
  if (ONLY && !ONLY.some((o) => name.toLowerCase().includes(o.toLowerCase()))) return;
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`✔ ${name} (${Date.now() - t0} ms)`);
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, err: String(e && e.message ? e.message : e).split('\n')[0] });
    console.log(`✖ ${name}: ${String(e && e.message ? e.message : e).split('\n').slice(0, 3).join(' | ')}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

// ---------------------------------------------------------------------------
// Priprema na test projektu: super admin, organizacija sa lokacijom, dva DJ-a.
// ---------------------------------------------------------------------------
const t = testEnv();
const RUN = rnd(6).toLowerCase();
const ORG = `e2e-${RUN}`;
const ORG_NAME = `E2E Klub ${RUN}`;
const LOC = 'bina';
const LOC_NAME = 'Glavna bina';
const accounts = {};
const created = { orgs: [], users: [] };

async function signup(label) {
  const email = `djz-e2e-${RUN}-${label}@example.com`;
  const password = rnd(20);
  const res = await fetch(`${t.url}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: t.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const d = await res.json().catch(() => null);
  if (!d || !d.user) throw new Error(`signup ${label}: ${res.status}`);
  created.users.push(d.user.id);
  accounts[label] = { email, password, uid: d.user.id };
  return accounts[label];
}

async function setup() {
  const sa = await signup('admin');
  const a = await signup('dja');
  const b = await signup('djb');
  await sql(`insert into public.super_admins (user_id) values ('${sa.uid}');
             insert into public.dj_profiles (user_id, display_name) values ('${a.uid}', 'DJ Marko'), ('${b.uid}', 'DJ Ana');`);
  const admin = await passwordUser(sa.email, sa.password);
  const org = await admin.rpc('admin_org_save', { p_id: null, p_name: ORG_NAME, p_slug: ORG, p_prefix: 'EE' });
  if (!org.ok || !org.data.ok) throw new Error(`admin_org_save: ${JSON.stringify(org.data)}`);
  created.orgs.push(org.data.id);
  accounts.orgId = org.data.id;
  const loc = await admin.rpc('admin_location_save', { p_org: org.data.id, p_id: null, p_name: LOC_NAME, p_slug: LOC, p_address: null, p_active: true });
  if (!loc.ok || !loc.data.ok) throw new Error(`admin_location_save: ${JSON.stringify(loc.data)}`);
  await admin.rpc('admin_location_save', { p_org: org.data.id, p_id: null, p_name: 'Terasa', p_slug: 'terasa', p_address: null, p_active: true });
  for (const u of [a, b]) {
    const m = await admin.rpc('admin_member_set', { p_org: org.data.id, p_user: u.uid, p_role: 'dj' });
    if (!m.ok || !m.data.ok) throw new Error(`admin_member_set: ${JSON.stringify(m.data)}`);
  }
}

async function cleanup() {
  const orgList = created.orgs.map((x) => `'${x}'`).join(',');
  const userList = created.users.map((x) => `'${x}'`).join(',');
  if (orgList) {
    await sql(`
      delete from public.votes where request_id in (select r.id from public.requests r join public.sessions s on s.id = r.session_id where s.org_id in (${orgList}));
      delete from public.coupon_attempts where org_id in (${orgList});
      update public.coupons set redeemed_request_id = null, redeemed_session_id = null where org_id in (${orgList});
      update public.sessions set now_playing_id = null where org_id in (${orgList});
      delete from public.requests where session_id in (select id from public.sessions where org_id in (${orgList}));
      delete from public.guest_presence where session_id in (select id from public.sessions where org_id in (${orgList}));
      delete from public.bans where org_id in (${orgList}) or session_id in (select id from public.sessions where org_id in (${orgList}));
      delete from public.events where org_id in (${orgList});
      delete from public.coupons where org_id in (${orgList});
      delete from public.coupon_batches where org_id in (${orgList});
      delete from public.sessions where org_id in (${orgList});
      delete from public.org_members where org_id in (${orgList});
      delete from public.locations where org_id in (${orgList});
      delete from public.org_themes where org_id in (${orgList});
      delete from public.org_slug_redirects where org_id in (${orgList});
      delete from public.organizations where id in (${orgList});`);
  }
  if (userList) {
    await sql(`delete from public.admin_audit_log where actor in (${userList});
               delete from public.super_admins where user_id in (${userList});
               delete from auth.users where id in (${userList});`);
  }
  // Anonimni gosti iz ovog testa (bez podataka posle brisanja nastupa).
  await sql(`delete from auth.users u where u.is_anonymous and u.created_at > now() - interval '2 hours'
               and not exists (select 1 from public.guest_presence p where p.guest_id = u.id)`);
}

await setup();

const browser = await chromium.launch({ headless: true });
const mobile = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'sr-RS' };

async function newGuest(path, label, extra = {}) {
  const ctx = await browser.newContext({ ...mobile, ...extra });
  const page = watch(await ctx.newPage(), label, extra.allowConsole ? { allow: extra.allowConsole } : {});
  await page.goto(`${BASE}${path}`);
  return { ctx, page };
}

async function waitGuestConnected(page, timeout = 45000) {
  await page.locator('#status-text', { hasText: 'Povezan' }).waitFor({ timeout });
  await page.locator('#main').waitFor({ state: 'visible', timeout });
}

/** DJ broji bar `n` gostiju. */
async function guestsAtLeast(page, n, timeout = 30000) {
  try {
    await page.waitForFunction((min) => {
      const m = document.querySelector('#status-text').textContent.match(/(\d+) gost/);
      return m && Number(m[1]) >= min;
    }, n, { timeout });
  } catch (e) {
    const status = await page.locator('#status-text').innerText().catch(() => '?');
    const rows = await sql(`select role, count(*)::int n, max(now() - last_seen)::text oldest from public.guest_presence where session_id = '${sid}' group by role`).catch((x) => x.message);
    throw new Error(`DJ broji manje od ${n} gostiju: „${status}”, presence: ${JSON.stringify(rows)}`);
  }
}

async function snack(page, text, timeout = 10000) {
  await page.locator('.snackbar-text', { hasText: text }).first().waitFor({ timeout });
}

async function djLogin(page, who) {
  await page.goto(`${BASE}dj`);
  await page.locator('#login').waitFor({ state: 'visible', timeout: 20000 });
  await page.locator('#login-email').fill(who.email);
  await page.locator('#login-pass').fill(who.password);
  await page.locator('#login-btn').click();
  await page.locator('#setup').waitFor({ state: 'visible', timeout: 20000 });
}

async function adminLogin(page) {
  await page.goto(`${BASE}admin`);
  await page.locator('#login').waitFor({ state: 'visible', timeout: 20000 });
  await page.locator('#login-email').fill(accounts.admin.email);
  await page.locator('#login-pass').fill(accounts.admin.password);
  await page.locator('#login-btn').click();
  await page.locator('#admin').waitFor({ state: 'visible', timeout: 20000 });
}

async function confirmModal(page, text) {
  await page.locator('.modal button', { hasText: text }).click();
}

// ---------------------------------------------------------------------------
let dj;
let djCtx;
let sid; // nastup DJ-a A
let sidB; // nastup DJ-a B
let tv;
let waiting; // stalni QR otvoren pre početka nastupa
let admin;
let adminCtx;
let coupons = [];
const guests = [];
const permanent = `${ORIGIN}/a/${ORG}/${LOC}`;

await step('Početna: samo demo, bez „Ja sam DJ”, mali link za prijavu DJ-eva', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = watch(await ctx.newPage(), 'index');
  await p.goto(`${BASE}index.html`);
  await p.locator('h1', { hasText: 'DJ Želje' }).waitFor();
  assert(!(await p.getByText('Ja sam DJ').count()), '„Ja sam DJ” je i dalje na početnoj');
  await p.locator('#demo-btn').waitFor();
  assert((await p.locator('a', { hasText: 'Prijava za DJ-eve' }).getAttribute('href')) === '/dj', 'link za DJ prijavu');
  await p.screenshot({ path: `${SHOTS}/index.png`, fullPage: true });
  const pm = await ctx.newPage();
  await pm.setViewportSize({ width: 390, height: 844 });
  watch(pm, 'index-mobile');
  await pm.goto(`${BASE}index.html`);
  const overflow = await pm.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert(!overflow, 'horizontalno skrolovanje na početnoj (mobilni)');
  await ctx.close();
});

await step('Neispravan link za gosta → lepa poruka', async () => {
  const { ctx, page } = await newGuest('g.html?s=nije-ispravno<script>', 'guest-bad');
  await page.locator('#notice-title', { hasText: 'Link nije ispravan' }).waitFor({ timeout: 5000 });
  await ctx.close();
});

await step('Nepostojeća organizacija → „Adresa ne postoji”', async () => {
  const { ctx, page } = await newGuest(`a/nema-takve-${RUN}`, 'landing-404');
  await page.locator('#notice-title', { hasText: 'Adresa ne postoji' }).waitFor({ timeout: 30000 });
  await ctx.close();
});

await step('Stalni QR bez nastupa → „Nastup nije u toku” (u imenu organizacije)', async () => {
  waiting = await newGuest(`a/${ORG}/${LOC}?sto=4`, 'landing-waiting');
  const p = waiting.page;
  await p.locator('#notice-title', { hasText: 'Nastup nije u toku' }).waitFor({ timeout: 30000 });
  assert((await p.locator('#org-name').textContent()) === ORG_NAME, 'ime organizacije');
  assert((await p.locator('#loc-name').textContent()) === LOC_NAME, 'ime lokacije');
  await p.screenshot({ path: `${SHOTS}/landing-not-live.png` });
});

await step('CDN ne učita biblioteku → jasna greška umesto prazne stranice', async () => {
  const ctx = await browser.newContext(mobile);
  await ctx.route('https://cdn.jsdelivr.net/**', (r) => r.abort());
  const page = watch(await ctx.newPage(), 'guest-cdn', { allow: [/Failed to load resource/, /ERR_FAILED/] });
  await page.goto(`${BASE}g.html?s=${crypto.randomUUID()}&sto=1`);
  await page.locator('.fatal h1', { hasText: 'Ne mogu da učitam aplikaciju' }).waitFor({ timeout: 10000 });
  await ctx.close();
});

await step('DJ: pogrešna lozinka, pa prijava i početak nastupa na lokaciji', async () => {
  djCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  // 400 je očekivan odgovor servera na pogrešnu lozinku.
  dj = watch(await djCtx.newPage(), 'dj', { allow: [/status of 400/] });
  await dj.goto(`${BASE}dj`);
  await dj.locator('#login-email').fill(accounts.dja.email);
  await dj.locator('#login-pass').fill('pogresna-lozinka');
  await dj.locator('#login-btn').click();
  await dj.locator('#login-error', { hasText: 'Pogrešan mejl ili lozinka' }).waitFor({ timeout: 15000 });
  await dj.locator('#login-pass').fill(accounts.dja.password);
  await dj.locator('#login-btn').click();
  await dj.locator('#setup').waitFor({ state: 'visible', timeout: 20000 });
  assert(!(await dj.locator('#setup-org-field').isVisible()), 'izbor organizacije za DJ-a sa jednom organizacijom');
  await dj.locator('#setup-loc').selectOption({ label: LOC_NAME });
  await dj.locator('#setup-name').fill('Petak uživo');
  await dj.screenshot({ path: `${SHOTS}/dj-setup.png` });
  await dj.locator('#setup-btn').click();
  await dj.locator('#status-text', { hasText: 'Uživo' }).waitFor({ timeout: 45000 });
  const link = await dj.locator('#guest-link').innerText();
  assert(link === permanent, `link za goste: ${link}`);
  await dj.locator('#guest-qr svg.qr').waitFor({ timeout: 15000 });
  sid = new URL(await dj.locator('#open-tv').getAttribute('href'), BASE).searchParams.get('s');
  assert(UUID_RE.test(sid || ''), `ID nastupa: ${sid}`);
});

await step('Otvoren stalni QR sam ulazi u nastup kad krene', async () => {
  const p = waiting.page;
  await p.waitForURL((u) => u.pathname === '/g.html' && u.searchParams.get('s') === sid, { timeout: 45000 });
  assert(new URL(p.url()).searchParams.get('sto') === '4', 'sto se izgubio');
  await waitGuestConnected(p);
  await waiting.ctx.close();
});

await step('TV i 3 gosta preko stalnog QR-a; TV prikazuje stalni link', async () => {
  const tvCtx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  tv = watch(await tvCtx.newPage(), 'tv');
  await tv.goto(`${BASE}tv.html?s=${sid}`);
  for (let i = 1; i <= 3; i++) guests.push(await newGuest(`a/${ORG}/${LOC}?sto=${i}`, `guest${i}`));
  for (const g of guests) {
    await g.page.waitForURL((u) => u.pathname === '/g.html', { timeout: 30000 });
    await waitGuestConnected(g.page);
  }
  await tv.locator('#status-text', { hasText: 'Uživo' }).waitFor({ timeout: 45000 });
  await tv.locator('#tv-empty-qr svg.qr').waitFor({ timeout: 15000 });
  const qrText = await tv.locator('#tv-empty-qr svg.qr').getAttribute('data-text');
  assert(qrText === permanent, `TV QR: ${qrText}`);
  await guestsAtLeast(dj, 3);
  await dj.locator('#status-text', { hasText: 'TV' }).waitFor({ timeout: 15000 });
});

await step('Drugi DJ tab je ogledalo: isto stanje, pauza se vidi u oba', async () => {
  const p2 = watch(await djCtx.newPage(), 'dj-tab2');
  await p2.goto(`${BASE}dj`);
  await p2.locator('#status-text', { hasText: 'Uživo' }).waitFor({ timeout: 30000 });
  assert((await p2.locator('#guest-link').innerText()) === permanent, 'drugi tab: drugi link');
  await p2.locator('#pause-btn').click();
  await dj.locator('#pause-btn[aria-pressed=true]').waitFor({ timeout: 8000 });
  await p2.locator('#pause-btn').click();
  await dj.locator('#pause-btn[aria-pressed=false]').waitFor({ timeout: 8000 });
  await p2.close();
});

await step('Gost 1: pretraga (Deezer JSONP) i predlog', async () => {
  const p = guests[0].page;
  await p.locator('#search').fill('ceca lepi grome');
  await p.locator('#results li').first().waitFor({ timeout: 15000 });
  const n = await p.locator('#results li').count();
  assert(n >= 1 && n <= 8, `rezultata: ${n}`);
  await p.screenshot({ path: `${SHOTS}/guest-search.png` });
  const first = p.locator('#results li').first();
  const title = await first.locator('.song-title').innerText();
  await first.locator('button', { hasText: 'Predloži' }).click();
  await snack(p, 'Predlog je poslat');
  await dj.locator('#queue li[data-id]', { hasText: title }).waitFor({ timeout: 8000 });
  guests[0].title = title;
  await p.locator('#queue li', { hasText: title }).locator('.tag-mine', { hasText: 'tvoj predlog' }).waitFor({ timeout: 8000 });
  await tv.locator('#tv-toast', { hasText: 'Nova pesma na listi' }).waitFor({ timeout: 8000 });
  await tv.locator('#tv-qr svg.qr').waitFor({ timeout: 8000 });
  const p3 = guests[2].page;
  await p3.locator('#search').fill('ceca lepi grome');
  await p3.locator('#results li.is-queued .on-list', { hasText: 'Već je na listi' }).first().waitFor({ timeout: 15000 });
  await p3.locator('#search-clear').click();
});

await step('Pretraga bez kvačica nalazi domaće izvođače', async () => {
  const p = guests[1].page;
  await p.locator('#search').fill('djordje balasevic');
  await p.locator('#results li').first().waitFor({ timeout: 15000 });
  const txt = await p.locator('#results').innerText();
  assert(/Balašević/i.test(txt), 'nema Balaševića u rezultatima');
  await p.locator('#search').fill('');
});

await step('Gost 2: ručni unos i glas za tuđi predlog', async () => {
  const p = guests[1].page;
  await p.locator('#manual summary').click();
  await p.locator('#manual-artist').fill('Riblja Čorba');
  await p.locator('#manual-title').fill('Lutka sa naslovne strane');
  await p.locator('#manual-send').click();
  await snack(p, 'Predlog je poslat');
  const row = p.locator('#queue li', { hasText: guests[0].title });
  await row.locator('button[data-action=vote]').click();
  await row.locator('button[data-action=vote][aria-pressed=true]').waitFor({ timeout: 8000 });
  await dj.locator('#queue li[data-id]', { hasText: guests[0].title }).locator('.dj-votes', { hasText: '2 glasa' }).waitFor({ timeout: 8000 });
  await row.locator('button[data-action=vote]').click();
  await row.locator('button[data-action=vote][aria-pressed=false]').waitFor({ timeout: 8000 });
  await row.locator('button[data-action=vote]').click();
  await row.locator('button[data-action=vote][aria-pressed=true]').waitFor({ timeout: 8000 });
});

await step('Duplikat (ćirilica) se računa kao glas', async () => {
  const p = guests[2].page;
  await p.locator('#manual summary').click();
  await p.locator('#manual-artist').fill('Рибља Чорба');
  await p.locator('#manual-title').fill('Лутка са насловне стране (Official Video)');
  await p.locator('#manual-send').click();
  await snack(p, 'Pesma je već na listi, dodat je tvoj glas');
  await sleep(1500);
  assert((await dj.locator('#queue li[data-id]').count()) === 2, 'duplikat je dodat kao nova pesma');
});

await step('Filter psovki odbija ručni unos', async () => {
  const p = guests[2].page;
  await p.locator('#manual-artist').fill('Neko');
  await p.locator('#manual-title').fill('J3b3m ti sv3');
  await p.locator('#manual-send').click();
  await snack(p, 'Unos sadrži nedozvoljene reči');
});

await step('Admin: pogrešna lozinka, prijava, „Uživo” prikazuje nastup', async () => {
  adminCtx = await browser.newContext(mobile);
  admin = watch(await adminCtx.newPage(), 'admin', { allow: [/status of 400/] });
  await admin.goto(`${BASE}admin`);
  const robots = await admin.locator('meta[name=robots]').getAttribute('content');
  assert(/noindex/.test(robots || ''), 'admin nema noindex');
  await admin.locator('#login-email').fill(accounts.admin.email);
  await admin.locator('#login-pass').fill('pogresna-lozinka');
  await admin.locator('#login-btn').click();
  await admin.locator('#login-error').waitFor({ state: 'visible', timeout: 15000 });
  await admin.locator('#login-pass').fill(accounts.admin.password);
  await admin.locator('#login-btn').click();
  await admin.locator('#admin').waitFor({ state: 'visible', timeout: 20000 });
  const card = admin.locator('.admin-card', { hasText: 'Petak uživo' });
  await card.waitFor({ timeout: 20000 });
  await card.getByText('DJ Marko').first().waitFor();
  await admin.screenshot({ path: `${SHOTS}/admin-live-390.png`, fullPage: true });
  const overflow = await admin.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert(!overflow, 'horizontalno skrolovanje u adminu (mobilni)');
});

await step('Admin: DJ bez admin uloge ne vidi /admin podatke', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = watch(await ctx.newPage(), 'admin-as-dj');
  await p.goto(`${BASE}admin`);
  await p.locator('#login-email').fill(accounts.djb.email);
  await p.locator('#login-pass').fill(accounts.djb.password);
  await p.locator('#login-btn').click();
  await p.locator('#denied').waitFor({ state: 'visible', timeout: 20000 });
  assert(!(await p.locator('#admin').isVisible()), 'DJ vidi admin');
  await ctx.close();
});

await step('Admin: serija kupona (kodovi se vide samo jednom)', async () => {
  await admin.locator('#tabs a[data-tab=kuponi]').click();
  await admin.locator('form', { hasText: 'Nova serija' }).waitFor({ timeout: 15000 });
  const form = admin.locator('form', { hasText: 'Nova serija' });
  await form.locator('input[type=number]').fill('3');
  await form.locator('button[type=submit]').click();
  await confirmModal(admin, 'Napravi');
  await admin.locator('.admin-print-code').nth(2).waitFor({ timeout: 15000 });
  coupons = await admin.locator('.admin-print-code').allInnerTexts();
  const serials = await admin.locator('.admin-print-serial').allInnerTexts();
  assert(coupons.length === 3 && coupons.every((c) => /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/.test(c)), `kodovi: ${coupons}`);
  assert(serials[0] === 'EE-000001' && serials[2] === 'EE-000003', `serijski: ${serials}`);
  await admin.screenshot({ path: `${SHOTS}/admin-coupons-once.png`, fullPage: true });
  await admin.locator('button', { hasText: 'Gotovo, sakrij' }).click();
  await confirmModal(admin, 'Sakrij');
  await admin.locator('.admin-print-code').first().waitFor({ state: 'detached', timeout: 10000 });
  // Ni ponovno učitavanje ne vraća kodove.
  await admin.reload();
  await admin.locator('form', { hasText: 'Nova serija' }).waitFor({ timeout: 15000 });
  assert(!(await admin.locator('.admin-print-code').count()), 'kodovi se vide posle osvežavanja');
  const html = await admin.content();
  assert(!coupons.some((c) => html.includes(c) || html.includes(c.replace('-', ''))), 'kod je i dalje u stranici');
});

await step('Kupon: pogrešan kod, ispravan kod sa posvetom, iskorišćen kupon', async () => {
  const p = guests[2].page;
  const row = p.locator('#queue li', { hasText: 'Lutka sa naslovne strane' });
  await row.locator('button[data-action=boost]').click();
  await p.locator('#boost-sheet').waitFor({ state: 'visible' });
  await p.locator('#boost-code').fill('ZZZZ-ZZZZ');
  await p.locator('label.ded-option', { hasText: 'Bez posvete' }).click();
  await p.locator('#boost-send').click();
  await p.locator('#boost-msg', { hasText: 'Pogrešan kod. Preostalo pokušaja: 4.' }).waitFor({ timeout: 8000 });
  const code = coupons[0];
  await p.locator('#boost-code').fill(` ${code.toLowerCase().replace('-', ' - ')} `);
  await p.locator('label.ded-option', { hasText: 'Za sto 3 🍻' }).click();
  await p.screenshot({ path: `${SHOTS}/guest-boost-sheet.png` });
  await p.locator('#boost-send').click();
  await snack(p, 'Boost je uključen');
  await p.locator('#boost-sheet').waitFor({ state: 'hidden' });
  const top = dj.locator('#queue li[data-id]').first();
  await top.locator('.badge-boost').waitFor({ timeout: 8000 });
  assert((await top.locator('.song-title').innerText()).includes('Lutka'), 'boostovana pesma nije prva');
  await top.locator('.dj-ded', { hasText: 'Za sto 3 🍻' }).waitFor();
  const p1 = guests[0].page;
  await p1.locator('#queue li', { hasText: guests[0].title }).locator('button[data-action=boost]').click();
  await p1.locator('#boost-code').fill(code);
  await p1.locator('label.ded-option', { hasText: 'Bez posvete' }).click();
  await p1.locator('#boost-send').click();
  await p1.locator('#boost-msg', { hasText: 'Kupon je već iskorišćen' }).waitFor({ timeout: 8000 });
  await p1.locator('#boost-cancel').click();
  const gFirst = await guests[1].page.locator('#queue li').first().locator('.song-title').innerText();
  assert(gFirst.includes('Lutka'), `gost vidi prvu: ${gFirst}`);
  assert(!(await tv.locator('#tv-shout').isVisible()), 'posveta na TV-u pre odobrenja');
});

await step('DJ odobrava posvetu → animacija na TV-u', async () => {
  await dj.locator('#queue li[data-id]').first().locator('button[data-action=ded-ok]').click();
  await tv.locator('#tv-shout .tv-shout-text', { hasText: 'Za sto 3 🍻' }).waitFor({ timeout: 10000 });
  await tv.screenshot({ path: `${SHOTS}/tv-dedication.png` });
  await guests[0].page.locator('#queue .ded-line', { hasText: 'Za sto 3 🍻' }).waitFor({ timeout: 8000 });
});

await step('DJ: Pušteno → Poništi → Enter, Sada svira i bodovi stolova', async () => {
  await dj.screenshot({ path: `${SHOTS}/dj-panel.png`, fullPage: true });
  await dj.locator('#queue li[data-id]').first().locator('button[data-action=played]').click();
  await dj.locator('.snackbar', { hasText: 'Pušteno:' }).locator('button', { hasText: 'Poništi' }).click();
  await dj.locator('#queue li[data-id]').first().filter({ hasText: 'Lutka sa naslovne strane' }).waitFor({ timeout: 8000 });
  await dj.locator('#now-playing', { hasText: 'Još ništa nije pušteno' }).waitFor({ timeout: 8000 });
  await dj.evaluate(() => document.activeElement && document.activeElement.blur());
  await dj.keyboard.press('Enter');
  await dj.locator('#now-playing', { hasText: 'Lutka sa naslovne strane' }).waitFor({ timeout: 8000 });
  await snack(guests[1].page, 'Sada svira tvoja pesma');
  for (const g of guests) await g.page.locator('#now-playing', { hasText: 'Lutka sa naslovne strane' }).waitFor({ timeout: 8000 });
  await tv.locator('#tv-now', { hasText: 'Lutka sa naslovne strane' }).waitFor({ timeout: 8000 });
  await tv.locator('#tv-leader li', { hasText: 'Sto 2' }).locator('text=2 boda').waitFor({ timeout: 8000 });
  await tv.locator('#tv-leader li', { hasText: 'Sto 3' }).locator('text=1 bod').waitFor({ timeout: 8000 });
  await guests[1].page.locator('#leader li.mine', { hasText: 'Sto 2' }).waitFor();
});

await step('Limit predloga: 2 na sat, jasna poruka koliko se čeka', async () => {
  const p = guests[0].page;
  await p.locator('#manual summary').click();
  await p.locator('#manual-artist').fill('Bajaga i Instruktori');
  await p.locator('#manual-title').fill('Moji drugovi');
  await p.locator('#manual-send').click();
  await snack(p, 'Predlog je poslat');
  await p.locator('#manual-artist').fill('Parni Valjak');
  await p.locator('#manual-title').fill('Jesen u meni');
  await p.locator('#manual-send').click();
  await snack(p, 'Sledeći predlog za');
  await p.locator('#limit-info', { hasText: 'Sledeći predlog za' }).waitFor({ timeout: 8000 });
});

await step('Admin pauzira predloge → gost vidi pauzu, glasanje radi; DJ nastavlja', async () => {
  await admin.locator('#tabs a[data-tab=uzivo]').click();
  const card = admin.locator('.admin-card', { hasText: 'Petak uživo' });
  await card.locator('button', { hasText: 'Pauziraj predloge' }).click();
  const p = guests[2].page;
  await p.locator('#paused-banner').waitFor({ state: 'visible', timeout: 10000 });
  await dj.locator('#pause-btn[aria-pressed=true]').waitFor({ timeout: 10000 });
  await p.locator('#manual-artist').fill('Zana');
  await p.locator('#manual-title').fill('Dodirni mi kolena');
  await p.locator('#manual-send').click();
  await snack(p, 'DJ je trenutno pauzirao predloge');
  const row = p.locator('#queue li', { hasText: 'Moji drugovi' });
  await row.locator('button[data-action=vote]').click();
  await row.locator('button[data-action=vote][aria-pressed=true]').waitFor({ timeout: 8000 });
  await dj.locator('#pause-btn').click();
  await p.locator('#paused-banner').waitFor({ state: 'hidden', timeout: 10000 });
});

await step('Odbij + Poništi, pa odbijena pesma ne može ponovo', async () => {
  const row = dj.locator('#queue li[data-id]', { hasText: 'Moji drugovi' });
  await row.locator('button[data-action=reject]').click();
  await dj.locator('.snackbar', { hasText: 'Odbijeno' }).locator('button', { hasText: 'Poništi' }).click();
  await dj.locator('#queue li[data-id]', { hasText: 'Moji drugovi' }).waitFor({ timeout: 8000 });
  await dj.locator('#queue li[data-id]', { hasText: 'Moji drugovi' }).locator('button[data-action=reject]').click();
  await dj.locator('#queue li[data-id]', { hasText: 'Moji drugovi' }).waitFor({ state: 'detached', timeout: 8000 });
  const p = guests[1].page;
  await p.locator('#manual-artist').fill('Bajaga i Instruktori');
  await p.locator('#manual-title').fill('Moji drugovi');
  await p.locator('#manual-send').click();
  await snack(p, 'DJ je već odbio ovu pesmu');
});

await step('Zabrana izvođača', async () => {
  await dj.locator('summary', { hasText: 'Podešavanja' }).click();
  await dj.locator('#ban-input').fill('Zana');
  await dj.locator('#ban-form button[type=submit]').click();
  await dj.locator('#ban-list li', { hasText: 'Zana' }).waitFor({ timeout: 8000 });
  const p = guests[1].page;
  await p.locator('#manual-artist').fill('ZANA');
  await p.locator('#manual-title').fill('Dodirni mi kolena');
  await p.locator('#manual-send').click();
  await snack(p, 'DJ je isključio ovu pesmu');
});

await step('Snimci ekrana: gost 390×844 i TV 1920×1080, dodirne površine', async () => {
  await guests[0].page.screenshot({ path: `${SHOTS}/guest-390x844.png` });
  await tv.waitForTimeout(7500);
  await tv.screenshot({ path: `${SHOTS}/tv-1920x1080.png` });
  for (const g of guests) {
    const overflow = await g.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert(!overflow, 'horizontalno skrolovanje kod gosta');
  }
  const small = await guests[0].page.evaluate(() => Array.from(document.querySelectorAll('#main button, #main summary, #main select, #main input'))
    .filter((el) => el.offsetParent !== null)
    .map((el) => { const r = el.getBoundingClientRect(); return { t: el.textContent.trim().slice(0, 20) || el.id, w: r.width, h: r.height }; })
    .filter((x) => x.w < 44 || x.h < 44));
  assert(!small.length, `premale dodirne površine: ${JSON.stringify(small)}`);
});

await step('Gost ostane bez interneta → poruka, pa automatski povratak', async () => {
  const p = guests[2].page;
  const t0 = Date.now();
  offlinePages.add(p);
  await guests[2].ctx.setOffline(true);
  await p.locator('#conn-banner').waitFor({ state: 'visible', timeout: 20000 });
  await guests[2].ctx.setOffline(false);
  await waitGuestConnected(p, 60000);
  console.log(`   ponovo povezan posle ${Date.now() - t0} ms`);
  await p.locator('#now-playing', { hasText: 'Lutka sa naslovne strane' }).waitFor({ timeout: 8000 });
  await p.locator('#conn-banner').waitFor({ state: 'hidden', timeout: 8000 });
  const row = p.locator('#queue li', { hasText: guests[0].title });
  const pressed = await row.locator('button[data-action=vote]').getAttribute('aria-pressed');
  await row.locator('button[data-action=vote]').click();
  await row.locator(`button[data-action=vote][aria-pressed=${pressed === 'true' ? 'false' : 'true'}]`).waitFor({ timeout: 8000 });
});

await step('Server nedostupan → gost vidi poruku, ponovni pokušaji i povratak', async () => {
  const ctx = await browser.newContext(mobile);
  let attempts = 0;
  let blocked = true;
  await ctx.route(/supabase\.co/, (r) => {
    if (!blocked) return r.continue();
    attempts++;
    return r.abort();
  });
  await ctx.routeWebSocket(/supabase\.co/, (ws) => {
    if (blocked) ws.close({ code: 1011, reason: 'test' });
    else ws.connectToServer();
  });
  const g = watch(await ctx.newPage(), 'guest-noserver', { allow: [/Failed to load resource/, /ERR_FAILED/, /WebSocket/] });
  await g.goto(`${BASE}g.html?s=${sid}&sto=5`);
  await g.locator('#notice-title', { hasText: 'Nema veze' }).waitFor({ timeout: 30000 });
  const before = attempts;
  await sleep(9000);
  assert(attempts > before, `nema novih pokušaja (${before} → ${attempts})`);
  blocked = false;
  await waitGuestConnected(g, 60000);
  await ctx.close();
});

await step('30 gostiju istovremeno: pozdrav, predlog i nalet glasova', async () => {
  const ctx = await browser.newContext();
  const p = watch(await ctx.newPage(), 'load30');
  await p.goto(`${BASE}index.html`);
  const cfg = await p.evaluate(async () => {
    const m = await import('./js/config.js');
    return { url: m.SUPABASE.url, key: m.SUPABASE.key, lib: m.LIBS.supabase.url };
  });
  await p.addScriptTag({ url: cfg.lib });
  const stats = await p.evaluate(async ({ sid, n, url, key }) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
    const st = { joined: 0, answers: 0, answersOk: 0, withState: 0, maxBytes: 0, msgs: 0 };
    const guests = await Promise.all(Array.from({ length: n }, async (_, i) => {
      const sb = window.supabase.createClient(url, key, { auth: { storage: mem(), persistSession: false, autoRefreshToken: false } });
      const { data, error } = await sb.auth.signInAnonymously();
      if (error) throw new Error(error.message);
      await sb.realtime.setAuth(data.session.access_token);
      const g = { sb, i, pub: null };
      const ch = sb.channel(`s:${sid}`, { config: { private: true } });
      ch.on('broadcast', { event: 'state' }, (m) => {
        st.msgs++;
        g.pub = m.payload.s;
        st.maxBytes = Math.max(st.maxBytes, new TextEncoder().encode(JSON.stringify(m.payload)).length);
      });
      await new Promise((res, rej) => ch.subscribe((s) => {
        if (s === 'SUBSCRIBED') { st.joined++; res(); } else if (s === 'CHANNEL_ERROR') rej(new Error('kanal'));
      }));
      g.ch = ch;
      return g;
    }));
    const call = async (g, fn, args) => {
      const { data, error } = await g.sb.rpc(fn, args);
      st.answers++;
      if (!error && data && data.ok !== false) st.answersOk++;
      return data;
    };
    const tbl = (g) => (g.i % 20) + 1;
    await Promise.all(guests.map((g) => call(g, 'guest_hello', { p_session: sid, p_role: 'guest', p_table: tbl(g) })));
    await Promise.all(guests.map((g) => call(g, 'guest_propose', { p_session: sid, p_song: { artist: `Load Izvođač ${g.i}`, title: `Load pesma ${g.i}` }, p_table: tbl(g) })));
    await sleep(4000);
    const t0 = Date.now();
    await Promise.all(guests.map((g) => Promise.all(((g.pub && g.pub.q) || []).slice(0, 3)
      .map((it) => call(g, 'guest_vote', { p_session: sid, p_item: it.i, p_on: true, p_table: tbl(g) })))));
    st.burstMs = Date.now() - t0;
    await sleep(3000);
    st.withState = guests.filter((g) => g.pub).length;
    st.queueLen = guests[0].pub ? guests[0].pub.q.length : -1;
    for (const g of guests) g.sb.removeChannel(g.ch);
    return st;
  }, { sid, n: 30, url: cfg.url, key: cfg.key });
  console.log('   load stats:', JSON.stringify(stats));
  assert(stats.joined === 30, `povezano ${stats.joined}/30`);
  assert(stats.withState === 30, `stanje primilo ${stats.withState}/30`);
  assert(stats.answersOk >= 30 + 30 + 80, `uspešnih odgovora ${stats.answersOk}/${stats.answers}`);
  assert(stats.maxBytes < 16000, `najveće stanje ${stats.maxBytes} B`);
  await guestsAtLeast(dj, 33, 20000);
  await ctx.close();
});

await step('DJ osveži stranicu → isti nastup i lista, gosti rade dalje', async () => {
  const before = await dj.locator('#queue li[data-id]').count();
  await dj.reload();
  await dj.locator('#status-text', { hasText: 'Uživo' }).waitFor({ timeout: 30000 });
  assert((await dj.locator('#guest-link').innerText()) === permanent, 'link se promenio');
  const after = await dj.locator('#queue li[data-id]').count();
  assert(after === before, `lista pre ${before}, posle ${after}`);
  await dj.locator('#now-playing', { hasText: 'Lutka sa naslovne strane' }).waitFor();
  const p = guests[1].page;
  const row = p.locator('#queue li').first();
  const pressed = await row.locator('button[data-action=vote]').getAttribute('aria-pressed');
  await row.locator('button[data-action=vote]').click();
  await row.locator(`button[data-action=vote][aria-pressed=${pressed === 'true' ? 'false' : 'true'}]`).waitFor({ timeout: 8000 });
});

let djB;
let djBCtx;
await step('Drugi DJ istovremeno u istoj organizaciji → stalni QR nudi izbor i pamti ga', async () => {
  djBCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  djB = watch(await djBCtx.newPage(), 'dj-b');
  await djLogin(djB, accounts.djb);
  await djB.locator('#setup-loc').selectOption({ label: 'Terasa' });
  await djB.locator('#setup-name').fill('Terasa set');
  await djB.locator('#setup-btn').click();
  await djB.locator('#status-text', { hasText: 'Uživo' }).waitFor({ timeout: 45000 });
  sidB = new URL(await djB.locator('#open-tv').getAttribute('href'), BASE).searchParams.get('s');
  assert(UUID_RE.test(sidB || '') && sidB !== sid, `drugi nastup: ${sidB}`);
  assert((await djB.locator('#guest-link').innerText()) === `${ORIGIN}/a/${ORG}/terasa`, 'link drugog DJ-a');

  // Adresa organizacije (bez lokacije): dva nastupa → izbor.
  const g = await newGuest(`a/${ORG}?sto=7`, 'landing-pick');
  await g.page.locator('#pick').waitFor({ state: 'visible', timeout: 30000 });
  assert((await g.page.locator('#pick-list li').count()) === 2, 'izbor ne nudi oba nastupa');
  await g.page.screenshot({ path: `${SHOTS}/landing-pick.png` });
  await g.page.locator('#pick-list button', { hasText: 'Terasa set' }).click();
  await g.page.waitForURL((u) => u.searchParams.get('s') === sidB, { timeout: 15000 });
  await waitGuestConnected(g.page);
  // Isti telefon ponovo skenira: izbor je zapamćen.
  await g.page.goto(`${BASE}a/${ORG}?sto=7`);
  await g.page.waitForURL((u) => u.pathname === '/g.html' && u.searchParams.get('s') === sidB, { timeout: 30000 });
  // QR lokacije vodi pravo na nastup te lokacije.
  await g.page.goto(`${BASE}a/${ORG}/${LOC}?sto=7`);
  await g.page.waitForURL((u) => u.pathname === '/g.html' && u.searchParams.get('s') === sid, { timeout: 30000 });
  await g.ctx.close();
  // Predlog u nastupu B ne utiče na nastup A.
  const gb = await newGuest(`g.html?s=${sidB}&sto=2`, 'guest-b');
  await waitGuestConnected(gb.page);
  await gb.page.locator('#manual summary').click();
  await gb.page.locator('#manual-artist').fill('Električni Orgazam');
  await gb.page.locator('#manual-title').fill('Igra rokenrol cela Jugoslavija');
  await gb.page.locator('#manual-send').click();
  await snack(gb.page, 'Predlog je poslat');
  await djB.locator('#queue li[data-id]', { hasText: 'Igra rokenrol' }).waitFor({ timeout: 8000 });
  await sleep(1000);
  assert(!(await dj.locator('#queue li[data-id]', { hasText: 'Igra rokenrol' }).count()), 'predlog B se pojavio kod DJ-a A');
  guests.push(gb);
  guests.b = gb;
});

await step('Admin vidi oba nastupa i završava drugi → gost vidi kraj, DJ B se vraća na početak', async () => {
  await admin.locator('#tabs a[data-tab=nastupi]').click();
  await admin.locator('#tabs a[data-tab=uzivo]').click();
  await admin.locator('.admin-card', { hasText: 'Terasa set' }).waitFor({ timeout: 20000 });
  await admin.locator('.admin-card', { hasText: 'Petak uživo' }).waitFor();
  await admin.locator('.admin-card', { hasText: 'Terasa set' }).locator('button', { hasText: 'Završi nastup' }).click();
  await confirmModal(admin, 'Završi nastup');
  await admin.locator('.admin-card', { hasText: 'Terasa set' }).waitFor({ state: 'detached', timeout: 15000 });
  await guests.b.page.locator('#notice-title', { hasText: 'Nastup je završen' }).waitFor({ timeout: 20000 });
  await djB.locator('#setup').waitFor({ state: 'visible', timeout: 30000 });
  // Audit beleži akcije administratora.
  await admin.locator('#tabs a[data-tab=audit]').click();
  await admin.getByText('admin_session_action', { exact: false }).first().waitFor({ timeout: 15000 }).catch(async () => {
    await admin.locator('.admin-table, .admin-timeline').first().waitFor({ timeout: 5000 });
  });
});

await step('Auto-kraj: nastup bez aktivnosti duže od podešenog se sam završava', async () => {
  await djB.locator('#setup-name').fill('Kasni set');
  await djB.locator('#setup-btn').click();
  await djB.locator('#status-text', { hasText: 'Uživo' }).waitFor({ timeout: 45000 });
  const sidC = new URL(await djB.locator('#open-tv').getAttribute('href'), BASE).searchParams.get('s');
  assert(UUID_RE.test(sidC || '') && sidC !== sidB, `treći nastup: ${sidC}`);
  const gc = await newGuest(`g.html?s=${sidC}&sto=3`, 'guest-c');
  await waitGuestConnected(gc.page);
  // Kraće podešavanje (0,01 h) i poslednja aktivnost pre 10 min; cron posao se poziva odmah.
  await sql(`update public.sessions set auto_end_hours = 0.01, last_activity_at = now() - interval '10 minutes' where id = '${sidC}';
             select private.auto_end();`);
  const row = await sql(`select status, ended_at is not null as has_end from public.sessions where id = '${sidC}'`);
  assert(row[0].status === 'ended' && row[0].has_end, `status: ${JSON.stringify(row)}`);
  const ev = await sql(`select count(*)::int as n from public.events where session_id = '${sidC}' and kind = 'auto_end'`);
  assert(ev[0].n === 1, 'nema događaja auto_end');
  await gc.page.locator('#notice-title', { hasText: 'Nastup je završen' }).waitFor({ timeout: 20000 });
  await djB.locator('#setup').waitFor({ state: 'visible', timeout: 30000 });
  // Nastup A je i dalje uživo.
  const a = await sql(`select status from public.sessions where id = '${sid}'`);
  assert(a[0].status === 'live', 'auto-kraj je završio i nastup A');
  await gc.ctx.close();
  await djBCtx.close();
});

await step('QR kartice: stalni link po stolu, dekodiranje (jsQR) i štampa', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 1000 } });
  const p = watch(await ctx.newPage(), 'qr');
  const href = await dj.locator('#open-qr').getAttribute('href');
  assert(href.includes(`org=${ORG}`) && href.includes(`loc=${LOC}`), `href: ${href}`);
  await p.goto(new URL(href, `${BASE}dj.html`).href);
  await p.locator('#from').fill('1');
  await p.locator('#to').fill('8');
  await p.locator('#qr-form button[type=submit]').click();
  await p.locator('.table-card').nth(7).waitFor({ timeout: 10000 });
  await p.screenshot({ path: `${SHOTS}/qr-cards.png`, fullPage: true });
  await p.addScriptTag({ url: 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js' });
  const decoded = await p.evaluate(async () => {
    const out = [];
    for (const card of Array.from(document.querySelectorAll('.table-card')).slice(0, 8)) {
      const svg = card.querySelector('svg.qr');
      const xml = new XMLSerializer().serializeToString(svg);
      const img = new Image();
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = 400;
      c.height = 400;
      const ctx2 = c.getContext('2d');
      ctx2.drawImage(img, 0, 0, 400, 400);
      const data = ctx2.getImageData(0, 0, 400, 400);
      const r = window.jsQR(data.data, 400, 400);
      out.push({ table: card.dataset.table, text: r ? r.data : null });
    }
    return out;
  });
  for (const d of decoded) assert(d.text === `${permanent}?sto=${d.table}`, `sto ${d.table}: dekodirano ${d.text}`);
  await p.emulateMedia({ media: 'print' });
  assert(!(await p.locator('#qr-form').isVisible()), 'kontrole se vide u štampi');
  const bg = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert(bg === 'rgb(255, 255, 255)', `pozadina u štampi: ${bg}`);
  await ctx.close();
});

await step('Admin: detalj nastupa sa vremenskom linijom i kuponom', async () => {
  await admin.goto(`${BASE}admin#nastup/${sid}`);
  await admin.locator('#view h1', { hasText: 'Petak uživo' }).waitFor({ timeout: 20000 });
  const txt = await admin.locator('#view').innerText();
  assert(txt.includes('EE-000001'), 'iskorišćeni kupon nije u detalju');
  assert(/Lutka sa naslovne strane/.test(txt), 'pesma nije u detalju');
  await admin.screenshot({ path: `${SHOTS}/admin-session-390.png`, fullPage: true });
});

await step('Kraj nastupa → gosti vide kraj, TV „ne nastupa”, stalni QR čeka sledeći', async () => {
  await dj.locator('#end-btn').click();
  await confirmModal(dj, 'Završi nastup');
  await dj.locator('#setup').waitFor({ state: 'visible', timeout: 15000 });
  for (const g of guests.slice(0, 3)) await g.page.locator('#notice-title', { hasText: 'Nastup je završen' }).waitFor({ timeout: 20000 });
  await tv.locator('#tv-msg-title', { hasText: 'DJ trenutno ne nastupa' }).waitFor({ timeout: 30000 });
  await dj.locator('#archive-box summary').click();
  await dj.locator('#archive-list li', { hasText: 'Petak uživo' }).waitFor({ timeout: 10000 });
  await guests[0].page.screenshot({ path: `${SHOTS}/guest-ended.png` });
  const g = await newGuest(`a/${ORG}/${LOC}`, 'landing-after');
  await g.page.locator('#notice-title', { hasText: 'Nastup nije u toku' }).waitFor({ timeout: 30000 });
  await g.ctx.close();
});

await step('Demo: „Pogledaj demo” otvara DJ panel (demo) i TV; simulirani gosti rade bez mreže', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const home = watch(await ctx.newPage(), 'demo-home');
  await home.goto(`${BASE}index.html`);
  const [tvPage] = await Promise.all([ctx.waitForEvent('page'), home.locator('#demo-btn').click()]);
  watch(tvPage, 'demo-tv');
  await tvPage.setViewportSize({ width: 1920, height: 1080 });
  await home.waitForURL(/dj\.html\?demo=1/);
  await home.locator('#demo-banner').waitFor({ state: 'visible' });
  const cnt = await home.locator('#demo-count').innerText();
  const n = Number(cnt.match(/\d+/)[0]);
  assert(n >= 8 && n <= 15, `simuliranih gostiju: ${n}`);
  await home.waitForFunction(() => document.querySelectorAll('#queue li[data-id]').length >= 4, null, { timeout: 30000 });
  await tvPage.locator('#tv-next li .song-title').first().waitFor({ timeout: 15000 });
  await home.locator('#status-text', { hasText: 'simuliranih gostiju' }).waitFor();
  await home.screenshot({ path: `${SHOTS}/demo-dj.png`, fullPage: true });
  await tvPage.waitForFunction(() => document.querySelectorAll('#tv-next li').length === 5, null, { timeout: 45000 });
  await tvPage.waitForTimeout(8000);
  const fit = await tvPage.evaluate(() => {
    const box = document.querySelector('#tv-next').parentElement.getBoundingClientRect();
    return Array.from(document.querySelectorAll('#tv-next li')).map((li) => li.getBoundingClientRect().bottom <= box.bottom + 1);
  });
  assert(fit.every(Boolean), `TV: ne staju sve pesme ${JSON.stringify(fit)}`);
  const pageFits = await tvPage.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight);
  assert(pageFits, 'TV stranica ima vertikalni skrol na 1920×1080');
  await tvPage.screenshot({ path: `${SHOTS}/demo-tv.png` });
  const ttl = await home.locator('#queue li[data-id]').first().locator('.song-title').innerText();
  await home.locator('#queue li[data-id]').first().locator('button[data-action=played]').click();
  await tvPage.locator('#tv-now', { hasText: ttl.replace(/\s*BOOST\s*$/i, '').trim() }).waitFor({ timeout: 10000 });
  await ctx.close();
});

await browser.close();
try {
  await cleanup();
} catch (e) {
  console.log(`Čišćenje nije uspelo: ${e.message}`);
}

console.log('\n================ REZULTAT ================');
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `  → ${r.err}`}`);
console.log(`\nGreške u konzoli: ${consoleProblems.length}`);
for (const c of consoleProblems) console.log(`  ${c}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} koraka prošlo.`);
process.exit(failed || consoleProblems.length ? 1 : 0);
