// End-to-end test (Playwright, Chromium) — ceo tok sa pravim PeerJS vezama.
// Pokretanje: 1) python -m http.server 8080   2) node tests/e2e.mjs
// Opciono: BASE_URL=https://<korisnik>.github.io/dj-zelje/ node tests/e2e.mjs
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8080/').replace(/\/?$/, '/');
const SHOTS = process.env.SHOTS || 'screenshots';
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
mkdirSync(SHOTS, { recursive: true });

const results = [];
const consoleProblems = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function watch(page, label, { allow = [] } = {}) {
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (allow.some((re) => re.test(text))) return;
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

// Test-instrumentacija (samo u testu): window.__blackhole = true tiho guta sve WebRTC poruke,
// bez zatvaranja veze — kao kad gost uđe u podrum ili promeni mrežu.
function installBlackhole() {
  window.__blackhole = false;
  const desc = Object.getOwnPropertyDescriptor(RTCDataChannel.prototype, 'onmessage');
  Object.defineProperty(RTCDataChannel.prototype, 'onmessage', {
    configurable: true,
    get() { return desc.get.call(this); },
    set(fn) {
      desc.set.call(this, typeof fn === 'function' ? function (e) { if (window.__blackhole) return undefined; return fn.call(this, e); } : fn);
    },
  });
  const send = RTCDataChannel.prototype.send;
  RTCDataChannel.prototype.send = function (d) { if (window.__blackhole) return undefined; return send.call(this, d); };
}

async function guestPage(hostId, table, label, extra = {}) {
  const ctx = await browser.newContext({ ...mobile, ...extra });
  await ctx.addInitScript(installBlackhole);
  const page = watch(await ctx.newPage(), label, extra.allowConsole ? { allow: extra.allowConsole } : {});
  await page.goto(`${BASE}g.html?id=${hostId}${table ? `&sto=${table}` : ''}`);
  return { ctx, page };
}

async function waitGuestConnected(page, timeout = 45000) {
  await page.locator('#status-text', { hasText: 'Povezan' }).waitFor({ timeout });
  await page.locator('#main').waitFor({ state: 'visible', timeout });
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

await step('Isti nastup otvoren na drugom uređaju → „Ponovno povezivanje…” na 3 s, posle 60 s jasna poruka', async () => {
  const saved = await dj.evaluate(() => ({ s: localStorage.getItem('djz_state'), r: localStorage.getItem('djz_peer_rand') }));
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctxB.addInitScript((d) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('djz_state', d.s);
      localStorage.setItem('djz_peer_rand', d.r);
      sessionStorage.setItem('seeded', '1');
    }
  }, saved);
  const pB = watch(await ctxB.newPage(), 'dj-duplicate');
  const t0 = Date.now();
  await pB.goto(`${BASE}dj.html`);
  await pB.locator('#status-text', { hasText: 'Ponovno povezivanje…' }).waitFor({ timeout: 20000 });
  await pB.locator('#net-problem-text', { hasText: 'odštampani QR kodovi i dalje važe' }).waitFor();
  const link = await pB.locator('#guest-link').innerText();
  assert(new URL(link).searchParams.get('id') === hostId, 'drugi uređaj je promenio ID');
  await pB.locator('#status-text', { hasText: 'Nastup je otvoren negde drugde' }).waitFor({ timeout: 80000 });
  const waited = Date.now() - t0;
  assert(waited >= 59000, `odustao posle ${waited} ms (treba ~60 s)`);
  await pB.locator('#net-retry').waitFor({ state: 'visible' });
  console.log(`   odustao od ponovnih pokušaja posle ${waited} ms`);
  await ctxB.close();
  // Originalni DJ i gosti rade bez prekida.
  await dj.locator('#status-text', { hasText: 'Uživo' }).waitFor();
  for (const g of guests) await waitGuestConnected(g.page, 5000);
});

await step('Signalni server nedostupan → jasna poruka i ponovni pokušaji (DJ i gost)', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  let attempts = 0;
  await ctx.routeWebSocket(/peerjs/, (ws) => { attempts++; ws.close({ code: 1011, reason: 'test' }); });
  const p = watch(await ctx.newPage(), 'dj-nosignal');
  await p.goto(`${BASE}dj.html`);
  await p.locator('#setup-name').fill('Test Bez Servera');
  await p.locator('#setup-form button[type=submit]').click();
  await p.locator('#status-text', { hasText: 'Server nedostupan' }).waitFor({ timeout: 30000 });
  await p.locator('#net-problem-text', { hasText: 'Pokušavam ponovo automatski' }).waitFor();
  const g = watch(await ctx.newPage(), 'guest-nosignal');
  await g.setViewportSize({ width: 390, height: 844 });
  await g.goto(`${BASE}g.html?id=${hostId}&sto=5`);
  await g.locator('#notice-title', { hasText: 'Server nije dostupan' }).waitFor({ timeout: 30000 });
  const before = attempts;
  await sleep(9000);
  assert(attempts > before, `nema novih pokušaja (${before} → ${attempts})`);
  await ctx.close();
});

await step('WebRTC ne uspe (strogi NAT) → posle 15 s poruka o WiFi-ju/VPN-u', async () => {
  const ctx = await browser.newContext(mobile);
  await ctx.addInitScript(() => {
    const Orig = window.RTCPeerConnection;
    function Blocked(cfg, ...rest) {
      return new Orig(Object.assign({}, cfg || {}, { iceServers: [], iceTransportPolicy: 'relay' }), ...rest);
    }
    Blocked.prototype = Orig.prototype;
    Object.setPrototypeOf(Blocked, Orig);
    window.RTCPeerConnection = Blocked;
  });
  const p = watch(await ctx.newPage(), 'guest-nowebrtc');
  const t0 = Date.now();
  await p.goto(`${BASE}g.html?id=${hostId}&sto=6`);
  await p.locator('#notice-text', { hasText: 'Probaj preko WiFi-ja lokala ili isključi VPN.' }).waitFor({ timeout: 30000 });
  const ms = Date.now() - t0;
  assert(ms >= 14000, `poruka prerano (${ms} ms)`);
  await p.screenshot({ path: `${SHOTS}/guest-webrtc-fail.png` });
  console.log(`   poruka posle ${ms} ms`);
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

await step('Gostu pukne veza (mreža tiho umre) → otkrivanje i automatsko ponovno povezivanje', async () => {
  const p = guests[2].page;
  const t0 = Date.now();
  await p.evaluate(() => { window.__blackhole = true; });
  // Gost mora sam da primeti tišinu (15 s) i prikaže stanje prekida.
  await p.locator('#status-text', { hasText: 'Veza prekinuta, pokušavam ponovo…' }).waitFor({ timeout: 25000 });
  const detectMs = Date.now() - t0;
  assert(detectMs >= 14000, `prekid otkriven prebrzo (${detectMs} ms)`);
  await p.locator('#conn-banner', { hasText: 'Veza prekinuta' }).waitFor({ state: 'visible' });
  await p.evaluate(() => { window.__blackhole = false; });
  await waitGuestConnected(p, 60000);
  console.log(`   prekid otkriven posle ${detectMs} ms, ponovo povezan posle ${Date.now() - t0} ms`);
  // Posle povezivanja host šalje kompletno stanje; gost može odmah da glasa.
  await p.locator('#now-playing', { hasText: 'Lutka sa naslovne strane' }).waitFor({ timeout: 5000 });
  await p.locator('#conn-banner').waitFor({ state: 'hidden', timeout: 5000 });
  const row = p.locator('#queue li', { hasText: guests[0].title });
  const pressed = await row.locator('button[data-action=vote]').getAttribute('aria-pressed');
  await row.locator('button[data-action=vote]').click();
  await row.locator(`button[data-action=vote][aria-pressed=${pressed === 'true' ? 'false' : 'true'}]`).waitFor({ timeout: 8000 });
  // Host je zatvorio mrtvu vezu (20 s tišine): i dalje tačno 3 gosta.
  await dj.locator('#status-text', { hasText: '3 gosta' }).waitFor({ timeout: 30000 });
});

await step('30 istovremenih simuliranih konekcija (grupisano slanje, mala poruka)', async () => {
  const ctx = await browser.newContext();
  const p = watch(await ctx.newPage(), 'load30');
  await p.goto(`${BASE}index.html`);
  await p.addScriptTag({ url: 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js' });
  const stats = await p.evaluate(async ({ hostId, n }) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const peer = new window.Peer(`djzload${Math.random().toString(36).slice(2, 12)}`, { host: '0.peerjs.com', port: 443, secure: true, path: '/', debug: 0 });
    await new Promise((res, rej) => { peer.on('open', res); peer.on('error', rej); setTimeout(() => rej(new Error('peer timeout')), 20000); });
    const conns = [];
    const st = { opened: 0, maxBytes: 0, statesDuringBurst: 0, res: 0, resOk: 0 };
    let burst = false;
    await Promise.all(Array.from({ length: n }, (_, i) => new Promise((resolve) => {
      const c = peer.connect(hostId, { reliable: true });
      const info = { c, last: null };
      conns.push(info);
      c.on('open', () => { st.opened++; c.send({ t: 'hello', role: 'guest', gid: `loadtest-gost-${i}-${Date.now()}`, table: (i % 20) + 1 }); resolve(); });
      c.on('data', (d) => {
        if (d && d.t === 'state') {
          info.last = d;
          st.maxBytes = Math.max(st.maxBytes, new TextEncoder().encode(JSON.stringify(d)).length);
          if (burst) st.statesDuringBurst++;
        }
        if (d && d.t === 'res') { st.res++; if (d.ok) st.resOk++; }
      });
      setTimeout(resolve, 40000);
    })));
    await sleep(1500);
    // Svaki predloži po pesmu.
    conns.forEach((x, i) => x.c.open && x.c.send({ t: 'propose', rid: `p${i}`, song: { artist: `Load Izvođač ${i}`, title: `Load pesma ${i}` } }));
    await sleep(2500);
    // Nalet glasova: svako glasa za prve 3 pesme.
    burst = true;
    const t0 = Date.now();
    for (const x of conns) {
      const q = x.last && x.last.s && x.last.s.q ? x.last.s.q.slice(0, 3) : [];
      q.forEach((it, j) => x.c.open && x.c.send({ t: 'vote', rid: `v${j}`, id: it.i, on: true }));
    }
    await sleep(3000);
    burst = false;
    st.burstMs = Date.now() - t0;
    st.queueLen = conns[0].last ? conns[0].last.s.q.length : -1;
    st.withState = conns.filter((x) => x.last).length;
    conns.forEach((x) => x.c.close());
    peer.destroy();
    return st;
  }, { hostId, n: 30 });
  console.log('   load stats:', JSON.stringify(stats));
  assert(stats.opened === 30, `otvoreno ${stats.opened}/30`);
  assert(stats.withState === 30, `stanje primilo ${stats.withState}/30`);
  assert(stats.resOk >= 30 + 60, `uspešnih odgovora ${stats.resOk}`);
  // 90 glasova; bez grupisanja bi svaka veza dobila ~90 poruka (2700). Sa grupisanjem po 300 ms mnogo manje.
  assert(stats.statesDuringBurst < 30 * 25, `previše poruka stanja u naletu: ${stats.statesDuringBurst}`);
  assert(stats.maxBytes < 16000, `najveća poruka ${stats.maxBytes} B`);
  await ctx.close();
});

await step('DJ osveži stranicu → stanje se vraća, isti ID, gosti se ponovo povezuju', async () => {
  const before = await dj.locator('#queue li[data-id]').count();
  await dj.reload();
  await dj.locator('#status-text', { hasText: 'Uživo' }).waitFor({ timeout: 75000 });
  const link = await dj.locator('#guest-link').innerText();
  assert(new URL(link).searchParams.get('id') === hostId, 'ID se promenio posle osvežavanja');
  const after = await dj.locator('#queue li[data-id]').count();
  assert(after === before, `lista pre ${before}, posle ${after}`);
  await dj.locator('#now-playing', { hasText: 'Lutka sa naslovne strane' }).waitFor();
  for (const g of guests) await waitGuestConnected(g.page, 90000);
  await tv.locator('#status-text', { hasText: 'Uživo' }).waitFor({ timeout: 90000 });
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
