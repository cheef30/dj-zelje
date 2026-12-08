// End-to-end test (Playwright, Chromium) — ceo tok preko pravog Supabase projekta.
// Pokretanje: 1) python -m http.server 8080   2) node tests/e2e.mjs
// Opciono: BASE_URL=https://dj-zelje.vercel.app/ node tests/e2e.mjs
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8080/').replace(/\/?$/, '/');
const SHOTS = process.env.SHOTS || 'screenshots';
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
mkdirSync(SHOTS, { recursive: true });

const results = [];
const consoleProblems = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const browser = await chromium.launch({ headless: true });
const mobile = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'sr-RS' };

async function guestPage(hostId, table, label, extra = {}) {
  const ctx = await browser.newContext({ ...mobile, ...extra });
  const page = watch(await ctx.newPage(), label, extra.allowConsole ? { allow: extra.allowConsole } : {});
  await page.goto(`${BASE}g.html?id=${hostId}${table ? `&sto=${table}` : ''}`);
  return { ctx, page };
}

async function waitGuestConnected(page, timeout = 45000) {
  await page.locator('#status-text', { hasText: 'Povezan' }).waitFor({ timeout });
  await page.locator('#main').waitFor({ state: 'visible', timeout });
}

/** DJ broji bar `n` gostiju (gosti iz drugih koraka mogu da se broje još 5 min). */
async function djGuestsAtLeast(n, timeout = 30000) {
  await dj.waitForFunction((min) => {
    const m = document.querySelector('#status-text').textContent.match(/(\d+) gost/);
    return m && Number(m[1]) >= min;
  }, n, { timeout });
}

async function snack(page, text, timeout = 10000) {
  await page.locator('.snackbar-text', { hasText: text }).first().waitFor({ timeout });
}

// ---------------------------------------------------------------------------
let dj;
let djCtx;
let hostId;
let codes = [];
let tv;
const guests = [];

await step('Početna strana se učitava (screenshot)', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = watch(await ctx.newPage(), 'index');
  await p.goto(`${BASE}index.html`);
  await p.locator('h1', { hasText: 'DJ Želje' }).waitFor();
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
  const { ctx, page } = await guestPage('nije-ispravno<script>', null, 'guest-bad');
  await page.locator('#notice-title', { hasText: 'Link nije ispravan' }).waitFor({ timeout: 5000 });
  await ctx.close();
});

await step('Gost skenira QR a DJ ne nastupa → „DJ trenutno ne nastupa”', async () => {
  const { ctx, page } = await guestPage('djz-niko-ne-nastupa-zz9zz9', 3, 'guest-notlive');
  await page.locator('#notice-title', { hasText: 'DJ trenutno ne nastupa' }).waitFor({ timeout: 30000 });
  const txt = await page.locator('#notice-text').innerText();
  assert(txt.includes('sama uključiti kad krene svirka'), `tekst: ${txt}`);
  await page.screenshot({ path: `${SHOTS}/guest-not-live.png` });
  await ctx.close();
});

await step('CDN ne učita biblioteku → jasna greška umesto prazne stranice', async () => {
  const ctx = await browser.newContext(mobile);
  await ctx.route('https://cdn.jsdelivr.net/**', (r) => r.abort());
  const page = watch(await ctx.newPage(), 'guest-cdn', { allow: [/Failed to load resource/, /ERR_FAILED/] });
  await page.goto(`${BASE}g.html?id=djz-test-abc123&sto=1`);
  await page.locator('.fatal h1', { hasText: 'Ne mogu da učitam aplikaciju' }).waitFor({ timeout: 10000 });
  await page.screenshot({ path: `${SHOTS}/guest-cdn-error.png` });
  await ctx.close();
});

await step('DJ: pokretanje nastupa', async () => {
  djCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  dj = watch(await djCtx.newPage(), 'dj');
  await dj.goto(`${BASE}dj.html`);
  await dj.locator('#setup-name').fill('Pab Sidro – DJ Marko');
  await dj.locator('#setup-form button[type=submit]').click();
  await dj.locator('#status-text', { hasText: 'Uživo' }).waitFor({ timeout: 45000 });
  const link = await dj.locator('#guest-link').innerText();
  hostId = new URL(link).searchParams.get('id');
  assert(/^djz-pab-sidro-dj-marko-[a-z0-9]{6}$/.test(hostId), `peer id: ${hostId}`);
  await dj.locator('#guest-qr svg.qr').waitFor({ timeout: 15000 });
  await dj.locator('#gen-codes').click();
  codes = await dj.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('djz_codes')).codes));
  assert(codes.length === 20, `kodova: ${codes.length}`);
  assert(codes.every((c) => /^[A-HJKMNP-Z2-9]{6}$/.test(c)), 'format kodova');
});

await step('TV i 3 gosta se povezuju', async () => {
  const tvCtx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  tv = watch(await tvCtx.newPage(), 'tv');
  await tv.goto(`${BASE}tv.html?id=${hostId}`);
  for (let i = 1; i <= 3; i++) guests.push(await guestPage(hostId, i, `guest${i}`));
  for (const g of guests) await waitGuestConnected(g.page);
  await tv.locator('#status-text', { hasText: 'Uživo' }).waitFor({ timeout: 45000 });
  // Prazna lista: veliki QR na sredini TV-a umesto „Sledeće”.
  await tv.locator('#tv-empty-qr svg.qr').waitFor({ timeout: 15000 });
  await dj.locator('#status-text', { hasText: '3 gosta' }).waitFor({ timeout: 15000 });
  const tvText = await dj.locator('#status-text').innerText();
  assert(tvText.includes('TV'), `DJ status: ${tvText}`);
});

await step('Isti nastup otvoren na drugom uređaju → jasna poruka, original radi dalje', async () => {
  const saved = await dj.evaluate(() => ({ s: localStorage.getItem('djz_state'), r: localStorage.getItem('djz_peer_rand') }));
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctxB.addInitScript((d) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('djz_state', d.s);
      localStorage.setItem('djz_peer_rand', d.r);
      sessionStorage.setItem('seeded', '1');
    }
  }, saved);
  // 403 je očekivan: baza odbija preuzimanje tuđeg nastupa.
  const pB = watch(await ctxB.newPage(), 'dj-duplicate', { allow: [/status of 403/] });
  await pB.goto(`${BASE}dj.html`);
  await pB.locator('#status-text', { hasText: 'Nastup je otvoren negde drugde' }).waitFor({ timeout: 30000 });
  await pB.locator('#net-problem-text', { hasText: 'otvoren na drugom uređaju' }).waitFor();
  await pB.locator('#net-retry').waitFor({ state: 'visible' });
  const link = await pB.locator('#guest-link').innerText();
  assert(new URL(link).searchParams.get('id') === hostId, 'drugi uređaj je promenio ID');
  await ctxB.close();
  // Originalni DJ i gosti rade bez prekida.
  await dj.locator('#status-text', { hasText: 'Uživo' }).waitFor();
  for (const g of guests) await waitGuestConnected(g.page, 5000);
});

await step('Server nedostupan → jasna poruka, ponovni pokušaji i povratak (DJ i gost)', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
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
  const allow = { allow: [/Failed to load resource/, /ERR_FAILED/, /WebSocket/] };
  const p = watch(await ctx.newPage(), 'dj-noserver', allow);
  await p.goto(`${BASE}dj.html`);
  await p.locator('#setup-name').fill('Test Bez Servera');
  await p.locator('#setup-form button[type=submit]').click();
  await p.locator('#status-text', { hasText: 'Nema veze' }).waitFor({ timeout: 30000 });
  await p.locator('#net-problem-text', { hasText: 'Nema veze sa serverom' }).waitFor();
  const g = watch(await ctx.newPage(), 'guest-noserver', allow);
  await g.setViewportSize({ width: 390, height: 844 });
  await g.goto(`${BASE}g.html?id=${hostId}&sto=5`);
  await g.locator('#notice-title', { hasText: 'Nema veze' }).waitFor({ timeout: 30000 });
  const before = attempts;
  await sleep(9000);
  assert(attempts > before, `nema novih pokušaja (${before} → ${attempts})`);
  // Server se vrati: oba se sama povežu.
  blocked = false;
  await p.locator('#status-text', { hasText: 'Uživo' }).waitFor({ timeout: 45000 });
  await waitGuestConnected(g, 45000);
  await p.locator('#end-btn').click();
  await p.locator('.modal button', { hasText: 'Završi nastup' }).click();
  await p.locator('#setup').waitFor({ state: 'visible', timeout: 10000 });
  await ctx.close();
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
  await dj.locator('#queue li[data-id]', { hasText: title }).waitFor({ timeout: 5000 });
  guests[0].title = title;
  // Gost vidi svoj predlog, TV javlja novu pesmu i vraća mali QR.
  await p.locator('#queue li', { hasText: title }).locator('.tag-mine', { hasText: 'tvoj predlog' }).waitFor({ timeout: 5000 });
  await tv.locator('#tv-toast', { hasText: 'Nova pesma na listi' }).waitFor({ timeout: 8000 });
  await tv.locator('#tv-qr svg.qr').waitFor({ timeout: 5000 });
  assert(!(await tv.locator('#tv-empty').isVisible()), 'veliki QR ostao uz punu listu');
  // Drugi gost u pretrazi vidi da je pesma već na listi.
  const p3 = guests[2].page;
  await p3.locator('#search').fill('ceca lepi grome');
  await p3.locator('#results li.is-queued .on-list', { hasText: 'Već je na listi' }).first().waitFor({ timeout: 15000 });
  await p3.locator('#results li.is-queued').first().locator('button', { hasText: 'Glasaj' }).waitFor();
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
  await row.locator('button[data-action=vote][aria-pressed=true]').waitFor({ timeout: 5000 });
  await dj.locator('#queue li[data-id]', { hasText: guests[0].title }).locator('.dj-votes', { hasText: '2 glasa' }).waitFor({ timeout: 5000 });
  // Povlačenje glasa i ponovno glasanje.
  await row.locator('button[data-action=vote]').click();
  await row.locator('button[data-action=vote][aria-pressed=false]').waitFor({ timeout: 5000 });
  await row.locator('button[data-action=vote]').click();
  await row.locator('button[data-action=vote][aria-pressed=true]').waitFor({ timeout: 5000 });
});

await step('Duplikat (ćirilica) se računa kao glas', async () => {
  const p = guests[2].page;
  await p.locator('#manual summary').click();
  await p.locator('#manual-artist').fill('Рибља Чорба');
  await p.locator('#manual-title').fill('Лутка са насловне стране (Official Video)');
  await p.locator('#manual-send').click();
  await snack(p, 'Pesma je već na listi, dodat je tvoj glas');
  assert((await dj.locator('#queue li[data-id]').count()) === 2, 'duplikat je dodat kao nova pesma');
});

await step('Filter psovki odbija ručni unos', async () => {
  const p = guests[2].page;
  await p.locator('#manual-artist').fill('Neko');
  await p.locator('#manual-title').fill('J3b3m ti sv3');
  await p.locator('#manual-send').click();
  await snack(p, 'Unos sadrži nedozvoljene reči');
});

await step('Boost: pogrešan kod, ispravan kod sa posvetom, iskorišćen kod', async () => {
  const p = guests[2].page;
  const row = p.locator('#queue li', { hasText: 'Lutka sa naslovne strane' });
  await row.locator('button[data-action=boost]').click();
  await p.locator('#boost-sheet').waitFor({ state: 'visible' });
  await p.locator('#boost-code').fill('ZZZ-ZZZ');
  await p.locator('#boost-send').click();
  await p.locator('#boost-msg', { hasText: 'Kod nije ispravan. Preostalo pokušaja: 4.' }).waitFor({ timeout: 5000 });
  const code = codes[0];
  await p.locator('#boost-code').fill(`${code.slice(0, 3).toLowerCase()} - ${code.slice(3).toLowerCase()}`);
  await p.locator('label.ded-option', { hasText: 'Za sto 3 🍻' }).click();
  await p.screenshot({ path: `${SHOTS}/guest-boost-sheet.png` });
  await p.locator('#boost-send').click();
  await snack(p, 'Boost je uključen');
  await p.locator('#boost-sheet').waitFor({ state: 'hidden' });
  // Na vrhu kod DJ-a, sa oznakom BOOST i posvetom na čekanju.
  const top = dj.locator('#queue li[data-id]').first();
  await top.locator('.badge-boost').waitFor({ timeout: 5000 });
  assert((await top.locator('.song-title').innerText()).includes('Lutka'), 'boostovana pesma nije prva');
  await top.locator('.dj-ded', { hasText: 'Za sto 3 🍻' }).waitFor();
  assert((await dj.title()).startsWith('(1) '), `naslov taba: ${await dj.title()}`);
  // Isti kod ponovo (od drugog gosta).
  const p1 = guests[0].page;
  await p1.locator('#queue li', { hasText: guests[0].title }).locator('button[data-action=boost]').click();
  await p1.locator('#boost-code').fill(code);
  await p1.locator('#boost-send').click();
  await p1.locator('#boost-msg', { hasText: 'Kod je već iskorišćen' }).waitFor({ timeout: 5000 });
  await p1.locator('#boost-cancel').click();
  // Gost vidi istu poziciju kao DJ.
  const gFirst = await guests[1].page.locator('#queue li').first().locator('.song-title').innerText();
  assert(gFirst.includes('Lutka'), `gost vidi prvu: ${gFirst}`);
  // Posveta se NE vidi na TV-u dok DJ ne odobri.
  assert(!(await tv.locator('#tv-shout').isVisible()), 'posveta na TV-u pre odobrenja');
});

await step('DJ odobrava posvetu → animacija na TV-u', async () => {
  await dj.locator('#queue li[data-id]').first().locator('button[data-action=ded-ok]').click();
  await tv.locator('#tv-shout .tv-shout-head', { hasText: 'Sto 3 je bacio Super Boost!' }).waitFor({ timeout: 8000 });
  await tv.locator('#tv-shout .tv-shout-text', { hasText: 'Za sto 3 🍻' }).waitFor();
  await tv.screenshot({ path: `${SHOTS}/tv-dedication.png` });
  await guests[0].page.locator('#queue .ded-line', { hasText: 'Za sto 3 🍻' }).waitFor({ timeout: 5000 });
  await dj.waitForFunction(() => !document.title.startsWith('('), null, { timeout: 5000 });
});

await step('DJ: Pušteno → Sada svira, istorija i bodovi stolova', async () => {
  await dj.screenshot({ path: `${SHOTS}/dj-panel.png`, fullPage: true });
  await dj.locator('#queue li[data-id]').first().locator('button[data-action=played]').click();
  // Pogrešan klik → Poništi vraća pesmu na listu.
  await dj.locator('.snackbar', { hasText: 'Pušteno:' }).locator('button', { hasText: 'Poništi' }).click();
  await dj.locator('#queue li[data-id]').first().filter({ hasText: 'Lutka sa naslovne strane' }).waitFor({ timeout: 5000 });
  await dj.locator('#now-playing', { hasText: 'Još ništa nije pušteno' }).waitFor({ timeout: 5000 });
  // Prečica: Enter pušta prvu pesmu.
  await dj.evaluate(() => document.activeElement && document.activeElement.blur());
  await dj.keyboard.press('Enter');
  await dj.locator('#now-playing', { hasText: 'Lutka sa naslovne strane' }).waitFor({ timeout: 5000 });
  await snack(guests[1].page, 'Sada svira tvoja pesma');
  await snack(guests[2].page, 'Sada svira pesma za koju si glasao');
  for (const g of guests) await g.page.locator('#now-playing', { hasText: 'Lutka sa naslovne strane' }).waitFor({ timeout: 5000 });
  await tv.locator('#tv-now', { hasText: 'Lutka sa naslovne strane' }).waitFor({ timeout: 8000 });
  // Predlagač (sto 2) +2, glasači: sto 3 (duplikat-glas i boost su isti gost) +1.
  await tv.locator('#tv-leader li', { hasText: 'Sto 2' }).locator('text=2 boda').waitFor({ timeout: 5000 });
  await tv.locator('#tv-leader li', { hasText: 'Sto 3' }).locator('text=1 bod').waitFor({ timeout: 5000 });
  await guests[1].page.locator('#leader li.mine', { hasText: 'Sto 2' }).waitFor();
  const stats = await dj.locator('#stats').innerText();
  assert(/sto 2/i.test(stats), `stats: ${stats}`);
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
  await snack(p, 'Sledeći predlog za 60 min');
  await p.locator('#limit-info', { hasText: 'Sledeći predlog za' }).waitFor({ timeout: 5000 });
});

await step('Pauza: predlozi ne, glasanje da', async () => {
  await dj.evaluate(() => document.activeElement && document.activeElement.blur());
  await dj.keyboard.press('p');
  await dj.locator('#pause-btn[aria-pressed=true]').waitFor({ timeout: 5000 });
  const p = guests[2].page;
  await p.locator('#paused-banner').waitFor({ state: 'visible', timeout: 5000 });
  await p.locator('#manual-artist').fill('Zana');
  await p.locator('#manual-title').fill('Dodirni mi kolena');
  await p.locator('#manual-send').click();
  await snack(p, 'DJ je trenutno pauzirao predloge');
  const row = p.locator('#queue li', { hasText: 'Moji drugovi' });
  await row.locator('button[data-action=vote]').click();
  await row.locator('button[data-action=vote][aria-pressed=true]').waitFor({ timeout: 5000 });
  await dj.locator('#pause-btn').click();
  await p.locator('#paused-banner').waitFor({ state: 'hidden', timeout: 5000 });
});

await step('Odbij + Poništi (snackbar 5 s), pa odbijena pesma ne može ponovo', async () => {
  const row = dj.locator('#queue li[data-id]', { hasText: 'Moji drugovi' });
  await row.locator('button[data-action=reject]').click();
  await dj.locator('.snackbar', { hasText: 'Odbijeno' }).locator('button', { hasText: 'Poništi' }).click();
  await dj.locator('#queue li[data-id]', { hasText: 'Moji drugovi' }).waitFor({ timeout: 5000 });
  await dj.locator('#queue li[data-id]', { hasText: 'Moji drugovi' }).locator('button[data-action=reject]').click();
  await dj.locator('#queue li[data-id]', { hasText: 'Moji drugovi' }).waitFor({ state: 'detached', timeout: 5000 });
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
  const p = guests[1].page;
  await p.locator('#manual-artist').fill('ZANA');
  await p.locator('#manual-title').fill('Dodirni mi kolena');
  await p.locator('#manual-send').click();
  await snack(p, 'DJ je isključio ovu pesmu');
});

await step('Snimci ekrana: gost 390×844 i TV 1920×1080', async () => {
  await guests[0].page.screenshot({ path: `${SHOTS}/guest-390x844.png` });
  await guests[0].page.screenshot({ path: `${SHOTS}/guest-390x844-full.png`, fullPage: true });
  await tv.waitForTimeout(7500); // da se animacija posvete završi
  await tv.screenshot({ path: `${SHOTS}/tv-1920x1080.png` });
  for (const g of guests) {
    const overflow = await g.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert(!overflow, 'horizontalno skrolovanje kod gosta');
  }
  // Dodirne površine najmanje 44×44 px.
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
  await p.locator('#status-text', { hasText: 'Veza prekinuta, pokušavam ponovo…' }).waitFor({ timeout: 15000 });
  await p.locator('#conn-banner', { hasText: 'Veza prekinuta' }).waitFor({ state: 'visible' });
  // Dok je van mreže, ništa ne može da se pošalje.
  assert(await p.locator('#queue button[data-action=vote]').first().isDisabled(), 'glas radi bez interneta');
  await guests[2].ctx.setOffline(false);
  await waitGuestConnected(p, 60000);
  console.log(`   ponovo povezan posle ${Date.now() - t0} ms`);
  await p.locator('#now-playing', { hasText: 'Lutka sa naslovne strane' }).waitFor({ timeout: 5000 });
  await p.locator('#conn-banner').waitFor({ state: 'hidden', timeout: 5000 });
  const row = p.locator('#queue li', { hasText: guests[0].title });
  const pressed = await row.locator('button[data-action=vote]').getAttribute('aria-pressed');
  await row.locator('button[data-action=vote]').click();
  await row.locator(`button[data-action=vote][aria-pressed=${pressed === 'true' ? 'false' : 'true'}]`).waitFor({ timeout: 8000 });
  await djGuestsAtLeast(3);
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
  const stats = await p.evaluate(async ({ hostId, n, url, key }) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
    const st = { joined: 0, answers: 0, answersOk: 0, withState: 0, maxBytes: 0 };
    const guests = await Promise.all(Array.from({ length: n }, async (_, i) => {
      const sb = window.supabase.createClient(url, key, { auth: { storage: mem(), persistSession: false, autoRefreshToken: false } });
      const { data, error } = await sb.auth.signInAnonymously();
      if (error) throw new Error(error.message);
      await sb.realtime.setAuth(data.session.access_token);
      const g = { sb, i, uid: data.user.id, pub: null };
      const ch = sb.channel(`djz:${hostId}`, { config: { private: true } });
      ch.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'requests', filter: `guest=eq.${g.uid}` }, (x) => {
        st.answers++;
        if (x.new.res && x.new.res.ok) st.answersOk++;
      });
      ch.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'sessions', filter: `id=eq.${hostId}` }, (x) => {
        g.pub = x.new.pub;
        st.maxBytes = Math.max(st.maxBytes, new TextEncoder().encode(JSON.stringify(x.new.pub)).length);
      });
      await new Promise((res) => ch.subscribe((s) => { if (s === 'SUBSCRIBED') { st.joined++; res(); } }));
      g.ch = ch;
      return g;
    }));
    const send = (g, body) => g.sb.from('requests').insert({ session_id: hostId, tbl: (g.i % 20) + 1, body });
    await Promise.all(guests.map((g) => send(g, { t: 'hello', role: 'guest' })));
    await sleep(1500);
    await Promise.all(guests.map((g) => send(g, { t: 'propose', song: { artist: `Load Izvođač ${g.i}`, title: `Load pesma ${g.i}` } })));
    await sleep(4000);
    // Nalet: svako glasa za prve 3 pesme sa liste.
    const t0 = Date.now();
    await Promise.all(guests.map((g) => Promise.all(((g.pub && g.pub.q) || []).slice(0, 3).map((it) => send(g, { t: 'vote', id: it.i, on: true })))));
    await sleep(6000);
    st.burstMs = Date.now() - t0;
    st.withState = guests.filter((g) => g.pub).length;
    st.queueLen = guests[0].pub ? guests[0].pub.q.length : -1;
    for (const g of guests) g.sb.removeChannel(g.ch);
    return st;
  }, { hostId, n: 30, url: cfg.url, key: cfg.key });
  console.log('   load stats:', JSON.stringify(stats));
  assert(stats.joined === 30, `povezano ${stats.joined}/30`);
  assert(stats.withState === 30, `stanje primilo ${stats.withState}/30`);
  assert(stats.answers >= 30 + 30 + 80, `odgovora ${stats.answers}`);
  assert(stats.answersOk >= 30 + 30 + 80, `uspešnih odgovora ${stats.answersOk}`);
  assert(stats.maxBytes < 16000, `najveće stanje ${stats.maxBytes} B`);
  await djGuestsAtLeast(33, 15000);
  await ctx.close();
});

await step('DJ osveži stranicu → stanje se vraća, isti ID, gosti se ponovo povezuju', async () => {
  const before = await dj.locator('#queue li[data-id]').count();
  await dj.reload();
  await dj.locator('#status-text', { hasText: 'Uživo' }).waitFor({ timeout: 30000 });
  const link = await dj.locator('#guest-link').innerText();
  assert(new URL(link).searchParams.get('id') === hostId, 'ID se promenio posle osvežavanja');
  const after = await dj.locator('#queue li[data-id]').count();
  assert(after === before, `lista pre ${before}, posle ${after}`);
  await dj.locator('#now-playing', { hasText: 'Lutka sa naslovne strane' }).waitFor();
  for (const g of guests) await waitGuestConnected(g.page, 30000);
  await tv.locator('#status-text', { hasText: 'Uživo' }).waitFor({ timeout: 30000 });
  // Posle osvežavanja DJ broji goste koji su se ponovo javili.
  await dj.locator('#status-text', { hasText: '3 gosta' }).waitFor({ timeout: 30000 });
  // Gost i dalje može da glasa.
  const p = guests[1].page;
  const row = p.locator('#queue li').first();
  const pressed = await row.locator('button[data-action=vote]').getAttribute('aria-pressed');
  await row.locator('button[data-action=vote]').click();
  await row.locator(`button[data-action=vote][aria-pressed=${pressed === 'true' ? 'false' : 'true'}]`).waitFor({ timeout: 8000 });
});

await step('Drugi DJ tab → „DJ panel je već otvoren u drugom tabu”', async () => {
  const p2 = watch(await djCtx.newPage(), 'dj-tab2');
  await p2.goto(`${BASE}dj.html`);
  await p2.locator('#blocked h1', { hasText: 'DJ panel je već otvoren u drugom tabu' }).waitFor({ timeout: 5000 });
  assert(!(await p2.locator('#live').isVisible()), 'drugi tab je pokrenuo panel');
  await p2.close();
});

await step('Deezer ne radi → ručni unos i dalje radi', async () => {
  const g = await guestPage(hostId, 9, 'guest-nodeezer', { allowConsole: [/Failed to load resource/, /ERR_FAILED/] });
  await g.ctx.route('https://api.deezer.com/**', (r) => r.abort());
  await waitGuestConnected(g.page);
  await g.page.locator('#search').fill('ceca');
  await g.page.locator('#search-state', { hasText: 'Pretraga ne radi' }).waitFor({ timeout: 10000 });
  assert(await g.page.locator('#manual').evaluate((d) => d.open), 'ručni unos nije otvoren');
  await g.page.locator('#manual-artist').fill('Zdravko Čolić');
  await g.page.locator('#manual-title').fill('Ti si mi u krvi');
  await g.page.locator('#manual-send').click();
  await snack(g.page, 'Predlog je poslat');
  await g.ctx.close();
});

await step('QR kartice: generisanje i dekodiranje (jsQR)', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 1000 } });
  const p = watch(await ctx.newPage(), 'qr');
  // Isti link kao dugme „QR za stolove” u DJ panelu.
  const href = await dj.locator('#open-qr').getAttribute('href');
  assert(href.includes(`id=${hostId}`) && href.includes('ime='), `href: ${href}`);
  await p.goto(new URL(href, `${BASE}dj.html`).href);
  await p.locator('#from').fill('1');
  await p.locator('#to').fill('8');
  await p.locator('#qr-form button[type=submit]').click();
  await p.locator('.table-card').nth(7).waitFor({ timeout: 10000 });
  assert((await p.locator('.table-card .tc-venue').first().innerText()) === 'Pab Sidro – DJ Marko', 'ime lokala na kartici');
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
      out.push({ table: card.dataset.table, text: r ? r.data : null, expected: svg.getAttribute('data-text') });
    }
    return out;
  });
  for (const d of decoded) {
    assert(d.text && d.text === d.expected, `sto ${d.table}: dekodirano ${d.text}`);
    const u = new URL(d.text);
    assert(u.searchParams.get('id') === hostId && u.searchParams.get('sto') === d.table && u.pathname.endsWith('/g.html'), `URL ${d.text}`);
  }
  // Print: bez dugmića i tamne pozadine.
  await p.emulateMedia({ media: 'print' });
  assert(!(await p.locator('#qr-form').isVisible()), 'kontrole se vide u štampi');
  const bg = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert(bg === 'rgb(255, 255, 255)', `pozadina u štampi: ${bg}`);
  await p.pdf({ path: `${SHOTS}/qr-cards-a4.pdf`, format: 'A4' }).catch(() => {});
  await p.emulateMedia({ media: 'screen' });
  await p.locator('#fmt').selectOption('a6');
  await p.locator('.print-sheet.fmt-a6').waitFor();
  await ctx.close();
});

await step('Stranica za štampu boost kodova', async () => {
  const p = watch(await djCtx.newPage(), 'kodovi');
  await p.goto(`${BASE}kodovi.html`);
  const n = await p.locator('.code-slip').count();
  assert(n === 19, `neiskorišćenih listića: ${n}`);
  const first = await p.locator('.cs-code').first().innerText();
  assert(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/.test(first), `format: ${first}`);
  await p.screenshot({ path: `${SHOTS}/kodovi.png`, fullPage: true });
  await p.close();
});

await step('Kraj nastupa → gosti i TV vide „DJ trenutno ne nastupa”', async () => {
  await dj.locator('#end-btn').click();
  await dj.locator('.modal button', { hasText: 'Završi nastup' }).click();
  await dj.locator('#setup').waitFor({ state: 'visible', timeout: 10000 });
  for (const g of guests) await g.page.locator('#notice-title', { hasText: 'DJ trenutno ne nastupa' }).waitFor({ timeout: 20000 });
  await tv.locator('#tv-msg-title', { hasText: 'DJ trenutno ne nastupa' }).waitFor({ timeout: 30000 });
  await dj.locator('#archive-box summary').click();
  await dj.locator('#archive-list li').first().waitFor();
  // Kodovi ostaju posle kraja nastupa.
  const left = await dj.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('djz_codes')).codes).length);
  assert(left === 20, `kodova posle kraja: ${left}`);
  await guests[0].page.screenshot({ path: `${SHOTS}/guest-ended.png` });
});

await step('localStorage blokiran → upozorenje, rad u memoriji', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(() => {
    Storage.prototype.setItem = function () { throw new DOMException('QuotaExceededError', 'QuotaExceededError'); };
  });
  const p = watch(await ctx.newPage(), 'dj-nostorage');
  await p.goto(`${BASE}dj.html`);
  await p.locator('#storage-warning').waitFor({ state: 'visible', timeout: 5000 });
  await p.locator('#setup').waitFor({ state: 'visible' });
  await ctx.close();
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
  await home.waitForFunction(() => document.querySelectorAll('#queue li[data-id]').length >= 6, null, { timeout: 45000 });
  await home.locator('#status-text', { hasText: 'simuliranih gostiju' }).waitFor();
  await home.screenshot({ path: `${SHOTS}/demo-dj.png`, fullPage: true });
  // TV: svih 5 sledećih pesama staje u ekran 1920×1080 (bez sečenja).
  await tvPage.waitForFunction(() => document.querySelectorAll('#tv-next li').length === 5, null, { timeout: 15000 });
  await tvPage.waitForTimeout(8000); // da prođe eventualna animacija posvete
  const fit = await tvPage.evaluate(() => {
    const box = document.querySelector('#tv-next').parentElement.getBoundingClientRect();
    return Array.from(document.querySelectorAll('#tv-next li')).map((li) => li.getBoundingClientRect().bottom <= box.bottom + 1);
  });
  assert(fit.every(Boolean), `TV: ne staju sve pesme ${JSON.stringify(fit)}`);
  const pageFits = await tvPage.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight);
  assert(pageFits, 'TV stranica ima vertikalni skrol na 1920×1080');
  await tvPage.screenshot({ path: `${SHOTS}/demo-tv-full-list.png` });
  // DJ u demou klikne Pušteno.
  const t = await home.locator('#queue li[data-id]').first().locator('.song-title').innerText();
  await home.locator('#queue li[data-id]').first().locator('button[data-action=played]').click();
  await tvPage.locator('#tv-now', { hasText: t.replace(/\s*BOOST\s*$/i, '').trim() }).waitFor({ timeout: 10000 });
  const ded = home.locator('button[data-action=ded-ok]').first();
  if (await ded.count()) {
    await ded.click();
    await tvPage.locator('#tv-shout').waitFor({ state: 'visible', timeout: 8000 });
  }
  await tvPage.screenshot({ path: `${SHOTS}/demo-tv.png` });
  await ctx.close();
});

await browser.close();

console.log('\n================ REZULTAT ================');
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `  → ${r.err}`}`);
console.log(`\nGreške u konzoli: ${consoleProblems.length}`);
for (const c of consoleProblems) console.log(`  ${c}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} koraka prošlo.`);
process.exit(failed || consoleProblems.length ? 1 : 0);
