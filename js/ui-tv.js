// js/ui-tv.js — TV ekran (tv.html?id=<peerId>, ili tv.html?demo=1 za demo).
// Read-only: šalje samo pozdrav (hello/ping), ništa drugo.
import { h, $, show, render, appBase, icon } from './dom.js';
import { ClientNet, DemoTvClient, loadPeer } from './net.js';
import { NET } from './config.js';
import { loadQr, qrSvg } from './qr.js';
import { showFatal, libErrorText } from './loader.js';
import * as L from './logic.js';

const params = new URLSearchParams(location.search);
const DEMO = params.get('demo') === '1';
let hostId = params.get('id') || '';

let pub = null;
let lastSeq = 0;
let client = null;
let qrFor = '';
const shown = new Set();
const shoutQueue = [];
let shouting = false;
let lastAdded = null;
let toastTimer = 0;
let qrOk = true;

function plural(n, one, few, many) {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return one;
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
  return many;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function coverEl(md5, label) {
  const url = L.coverUrl(md5, 250);
  if (url) return h('img', { class: 'cover', src: url, alt: '', referrerpolicy: 'no-referrer' });
  return h('span', { class: 'cover', 'aria-hidden': 'true' }, String(label || '♪').trim().charAt(0).toUpperCase() || '♪');
}

function bigMessage(name, title, text, spinning = false) {
  const box = $('#tv-msg-icon');
  render(box, icon(name));
  box.classList.toggle('is-spinning', spinning);
  $('#tv-msg-title').textContent = title;
  $('#tv-msg-text').textContent = text;
  show($('#tv-msg'), true);
  show($('#tv-main'), false);
  show($('#tv-side'), false);
}

function showBoard() {
  show($('#tv-msg'), false);
  show($('#tv-main'), true);
  show($('#tv-side'), true);
}

// ---------------------------------------------------------------------------

const PILL = {
  connecting: ['st-warn', 'Povezivanje…'],
  connected: ['st-ok', 'Uživo'],
  reconnecting: ['st-warn', 'Ponovno povezivanje…'],
  'not-live': ['st-idle', 'DJ ne nastupa'],
  unreachable: ['st-err', 'Nema veze, pokušavam ponovo…'],
  'server-down': ['st-err', 'Server nedostupan, pokušavam ponovo…'],
  unsupported: ['st-err', 'Nije podržano'],
};

function onStatus(s) {
  const [cls, text] = PILL[s] || PILL.connecting;
  $('#status-pill').className = `status ${cls}`;
  $('#status-text').textContent = text;
  $('#tv-status').classList.toggle('can-hide', s === 'connected');
  if (s === 'not-live') {
    pub = null;
    bigMessage('record', 'DJ trenutno ne nastupa', DEMO ? 'Pokreni demo sa početne stranice.' : 'Ekran se sam uključuje kad krene svirka.');
  } else if (s === 'unsupported') {
    bigMessage('alert', 'Pregledač nije podržan', 'Otvori TV ekran u Chrome-u, Edge-u ili Safari-ju.');
  } else if (!pub) {
    if (s === 'unreachable') bigMessage('wifi-off', 'Ne mogu da se povežem', 'Proveri internet na ovom uređaju. Pokušavam ponovo.');
    else if (s === 'server-down') bigMessage('wifi-off', 'Server nije dostupan', 'Pokušavam ponovo.');
    else bigMessage('record', 'Povezivanje…', '', true);
  }
}

function onMessage(d) {
  if (!d || typeof d !== 'object' || d.t !== 'state') return;
  // Demo (BroadcastChannel) je uvek u redosledu, a DJ tab može da se osveži pa seq kreće od nule.
  if (!DEMO && typeof d.seq === 'number') {
    if (d.seq <= lastSeq) return;
    lastSeq = d.seq;
  }
  if (!d.s || typeof d.s !== 'object' || !Array.isArray(d.s.q)) return;
  if (DEMO && typeof d.pid === 'string' && L.isValidHostId(d.pid)) hostId = d.pid;
  if (DEMO && !d.pid) hostId = '';
  const first = !pub;
  pub = d.s;
  showBoard();
  renderAll(first);
}

// ---------------------------------------------------------------------------

function renderAll(first) {
  const name = typeof pub.name === 'string' && pub.name ? pub.name : 'DJ Želje';
  $('#tv-name').textContent = name;
  document.title = `TV · ${name}`;
  renderNow();
  renderNext();
  renderLeader();
  renderEmpty();
  renderQr();
  announceAdded(first);
  queueShouts(first);
}

/** Prazna lista → veliki QR na sredini (ako znamo link za goste). */
function renderEmpty() {
  const empty = !pub.q.length && !!hostId && qrOk;
  const main = $('#app');
  main.classList.toggle('is-empty', empty);
  main.classList.toggle('no-now', !pub.np);
  show($('#tv-empty'), empty);
}

/** Kratko „Nova pesma na listi” kad neko predloži pesmu. */
function announceAdded(first) {
  const la = pub.la && typeof pub.la === 'object' && typeof pub.la.i === 'string' ? pub.la : null;
  const prev = lastAdded;
  lastAdded = la ? la.i : null;
  if (first || !la || la.i === prev) return;
  const box = $('#tv-toast');
  render(box,
    icon('note'),
    h('div', { class: 'tv-toast-body' },
      h('div', { class: 'tv-toast-label' }, 'Nova pesma na listi'),
      h('div', { class: 'tv-toast-song' }, String(la.t), h('span', null, ` — ${String(la.a)}`))));
  // Ponovo pokreni animaciju i kad toast već stoji.
  show(box, false);
  void box.offsetWidth;
  show(box, true);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => show(box, false), 5000);
}

function renderNow() {
  const np = pub.np;
  $('#tv-now-box').classList.toggle('is-idle', !np);
  if (!np) {
    render($('#tv-now'), h('div', { class: 'np-title' }, pub.q.length ? 'Uskoro kreće' : 'Predloži prvu pesmu'));
    return;
  }
  render($('#tv-now'),
    h('div', { class: 'song' },
      coverEl(np.c, np.a),
      h('div', { class: 'song-text' },
        h('div', { class: 'np-title' }, String(np.t)),
        h('div', { class: 'np-artist' }, String(np.a)))));
}

function renderNext() {
  const ol = $('#tv-next');
  const list = pub.q.slice(0, L.LIMITS.TV_NEXT);
  if (!list.length) {
    render(ol, h('li', { class: 'empty' }, 'Lista je prazna. Skeniraj QR kod i predloži pesmu.'));
    return;
  }
  render(ol, list.map((it, i) =>
    h('li', { class: it.b ? 'is-boost' : '' },
      h('span', { class: 'qpos' }, pad2(i + 1)),
      h('div', { class: 'song-text' },
        h('div', { class: 'song-title' }, String(it.t), it.b ? ' ' : '', it.b ? h('span', { class: 'badge badge-boost' }, 'Boost') : null),
        h('div', { class: 'song-artist' }, String(it.a))),
      h('span', { class: 'tv-votes', 'aria-label': `${it.v} glasova` }, icon('up'), String(it.v)))));
}

function renderLeader() {
  const ol = $('#tv-leader');
  const rows = Array.isArray(pub.tb) ? pub.tb.slice(0, 8) : [];
  if (!rows.length) {
    render(ol, h('li', { class: 'muted' }, 'Glasaj za pesme i skupljaj bodove za svoj sto.'));
    return;
  }
  render(ol, rows.map(([t, pts], i) =>
    h('li', null,
      h('span', { class: 'rank' }, String(i + 1)),
      h('span', null, `Sto ${t}`),
      h('span', { class: 'pts' }, `${pts} ${plural(pts, 'bod', 'boda', 'bodova')}`))));
}

function renderQr() {
  const box = $('#tv-qr-box');
  if (!hostId) {
    show(box, false);
    qrFor = '';
    return;
  }
  const link = `${appBase()}g.html?id=${encodeURIComponent(hostId)}`;
  if (qrFor === link) return;
  qrFor = link;
  loadQr().then(
    () => {
      render($('#tv-qr'), qrSvg(link, { label: 'QR kod: skeniraj i predloži pesmu', margin: 2 }));
      render($('#tv-empty-qr'), qrSvg(link, { label: 'QR kod: skeniraj i predloži prvu pesmu', margin: 2 }));
      show(box, true);
    },
    () => {
      qrOk = false;
      show(box, false);
      $('#app').classList.remove('is-empty');
      show($('#tv-empty'), false);
    },
  );
}

// ---------------------------------------------------------------------------
// animacija posveta (samo one koje je DJ odobrio)
// ---------------------------------------------------------------------------

function queueShouts(first) {
  const list = Array.isArray(pub.ded) ? pub.ded : [];
  for (const d of list) {
    if (!d || typeof d.id !== 'string' || shown.has(d.id)) continue;
    shown.add(d.id);
    // Pri prvom učitavanju ne puštaj stare posvete (starije od 60 s).
    const fresh = typeof d.at === 'number' && typeof pub.now === 'number' && pub.now - d.at < 60000;
    if (first && !fresh) continue;
    shoutQueue.push(d);
  }
  if (!shouting) nextShout();
}

function nextShout() {
  const d = shoutQueue.shift();
  if (!d) {
    shouting = false;
    show($('#tv-shout'), false);
    return;
  }
  shouting = true;
  render($('#tv-shout-inner'),
    icon('bolt', 'i-fill'),
    h('div', { class: 'tv-shout-head' }, String(d.h || 'Super Boost!')),
    d.x ? h('div', { class: 'tv-shout-text' }, String(d.x)) : null,
    h('div', { class: 'tv-shout-song' }, icon('note'), `${String(d.a)} — ${String(d.t)}`));
  show($('#tv-shout'), true);
  setTimeout(nextShout, 7000);
}

// ---------------------------------------------------------------------------

function setupFullscreen() {
  const el = document.documentElement;
  const req = el.requestFullscreen || el.webkitRequestFullscreen;
  const enabled = document.fullscreenEnabled || document.webkitFullscreenEnabled;
  if (!req || !enabled) return;
  const btn = $('#fs-btn');
  show(btn, true);
  btn.addEventListener('click', () => {
    const isFs = document.fullscreenElement || document.webkitFullscreenElement;
    try {
      if (isFs) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      else {
        const p = req.call(el);
        if (p && p.catch) p.catch(() => {});
      }
    } catch (e) {
      /* fullscreen nije dozvoljen */
    }
  });
}

/** Posle 3 s bez pomeranja miša sakrij kursor i status (ako je sve u redu). */
function setupIdle() {
  let timer = 0;
  const wake = () => {
    document.body.classList.remove('is-idle');
    clearTimeout(timer);
    timer = setTimeout(() => document.body.classList.add('is-idle'), 3000);
  };
  ['mousemove', 'pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, wake, { passive: true }));
  wake();
}

function init() {
  setupFullscreen();
  setupIdle();
  bigMessage('record', 'Povezivanje…', '', true);
  if (DEMO) {
    hostId = '';
    client = new DemoTvClient();
    client.on('status', onStatus);
    client.on('message', onMessage);
    client.start();
    return;
  }
  if (!L.isValidHostId(hostId)) {
    $('#status-pill').className = 'status st-err';
    $('#status-text').textContent = 'Neispravan link';
    bigMessage('qr', 'Link nije ispravan', 'Otvori TV ekran preko dugmeta „TV ekran” u DJ panelu.');
    return;
  }
  loadPeer().then(
    () => {
      client = new ClientNet({ hostId, backoff: NET.tvBackoff, hello: () => ({ t: 'hello', role: 'tv' }) });
      client.on('status', onStatus);
      client.on('message', onMessage);
      client.on('open', () => {
        lastSeq = 0;
      });
      client.start();
    },
    () => showFatal('Ne mogu da učitam TV ekran', libErrorText()),
  );
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && client) client.wake();
  });
  window.addEventListener('online', () => client && client.wake());
}

init();
