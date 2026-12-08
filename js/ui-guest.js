// js/ui-guest.js — ekran za gosta (g.html?s=<id nastupa>&sto=<broj>&a=<adresa lokala>).
// Gost samo šalje ZAHTEVE serveru. Jedini izuzetak je glas: prikazuje se odmah, a vraća se ako server odbije.
import { h, $, show, render, snackbar, icon } from './dom.js';
import { createStore } from './storage.js';
import { ClientNet } from './net.js';
import { NET } from './config.js';
import { createLiveSearch } from './search.js';
import { showFatal, libErrorText } from './loader.js';
import * as L from './logic.js';
import { fullscreenOnFirstTap } from './fullscreen.js';

const params = new URLSearchParams(location.search);
const sessionId = params.get('s') || '';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Stalna adresa lokala (/a/<org>[/<lokacija>]) sa koje je gost došao: tu čeka sledeći nastup.
const backPath = /^\/a\/[a-z0-9-]{2,40}(\/[a-z0-9-]{2,40})?$/.test(params.get('a') || '') ? params.get('a') : '';

const store = createStore({
  onProblem: () => snackbar('Pregledač ne čuva podatke. Ne osvežavaj stranicu.', { timeout: 7000 }),
});

function parseTable(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= L.LIMITS.MAX_TABLE ? n : null;
}

const tableFromUrl = parseTable(params.get('sto'));
let table = tableFromUrl || parseTable(store.get('djz_table'));


let net = null;
let pub = null;
let me = null;
let lastSeq = 0;
let everState = false;
let boostTarget = null;
let ridCounter = 0;
const pending = new Map();
// Glasovi poslati DJ-u: id → { on, settled }. Prikazuju se odmah, dok ne stigne novo stanje.
const optimistic = new Map();
let searchResults = null;
const reduceMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

// ---------------------------------------------------------------------------

function plural(n, one, few, many) {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return one;
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
  return many;
}

function coverEl(md5, label) {
  const url = L.coverUrl(md5, 112);
  if (url) return h('img', { class: 'cover', src: url, alt: '', loading: 'lazy', width: 52, height: 52, referrerpolicy: 'no-referrer' });
  return h('span', { class: 'cover', 'aria-hidden': 'true' }, String(label || '♪').trim().charAt(0).toUpperCase() || '♪');
}

function connected() {
  return !!(net && net.connected);
}

function toast(res) {
  snackbar(res.msg || (res.ok ? 'Gotovo.' : 'Nije uspelo.'), { tone: res.ok ? '' : 'tone-err', timeout: res.ok ? 3500 : 5000 });
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function buzz(pattern) {
  try {
    if (navigator.vibrate) navigator.vibrate(pattern);
  } catch (e) {
    /* vibracija nije dozvoljena */
  }
}

/** Glas kako ga gost trenutno vidi (uključujući još nepotvrđen). */
function voteView(it) {
  const votes = me && Array.isArray(me.votes) ? me.votes : [];
  const server = votes.indexOf(it.i) !== -1;
  const o = optimistic.get(it.i);
  if (!o) return { on: server, count: it.v };
  // Lista je već stigla sa novim brojem: ne dodaji glas dvaput.
  if (o.base !== undefined && it.v !== o.base) return { on: o.on, count: it.v };
  let count = it.v;
  if (o.on && !server) count += 1;
  if (!o.on && server) count = Math.max(0, count - 1);
  return { on: o.on, count };
}

// ---------------------------------------------------------------------------
// zahtevi ka DJ-u
// ---------------------------------------------------------------------------

function request(msg) {
  return new Promise((resolve) => {
    if (!connected()) {
      resolve({ ok: false, msg: 'Nisi povezan sa DJ-em. Sačekaj da se veza vrati.' });
      return;
    }
    ridCounter += 1;
    const rid = `r${Date.now().toString(36)}${ridCounter.toString(36)}`;
    const timer = setTimeout(() => {
      pending.delete(rid);
      resolve({ ok: false, msg: 'DJ ne odgovara. Probaj ponovo.' });
    }, NET.requestTimeout);
    pending.set(rid, (res) => {
      clearTimeout(timer);
      pending.delete(rid);
      resolve(res);
    });
    if (!net.send(Object.assign({}, msg, { rid }))) {
      clearTimeout(timer);
      pending.delete(rid);
      resolve({ ok: false, msg: 'Slanje nije uspelo. Probaj ponovo.' });
    }
  });
}

function failAllPending(text) {
  for (const fn of Array.from(pending.values())) fn({ ok: false, msg: text });
}

async function busy(btn, fn) {
  const old = Array.from(btn.childNodes);
  btn.disabled = true;
  btn.dataset.pending = '1';
  btn.setAttribute('aria-busy', 'true');
  render(btn, 'Šaljem…');
  try {
    return await fn();
  } finally {
    btn.dataset.pending = '';
    btn.removeAttribute('aria-busy');
    btn.disabled = !connected();
    render(btn, old);
  }
}

// ---------------------------------------------------------------------------
// status veze
// ---------------------------------------------------------------------------

const PILL = {
  connecting: ['st-warn', 'Povezivanje…'],
  connected: ['st-ok', 'Povezan'],
  reconnecting: ['st-warn', 'Veza prekinuta, pokušavam ponovo…'],
  'not-live': ['st-idle', 'DJ ne nastupa'],
  unavailable: ['st-idle', 'Trenutno nedostupno'],
  'server-down': ['st-err', 'Server nedostupan'],
};

function setNotice(name, title, text, spinning = false, link = null) {
  const box = $('#notice-icon');
  render(box, icon(name));
  box.classList.toggle('is-spinning', spinning);
  $('#notice-title').textContent = title;
  $('#notice-text').textContent = text;
  const a = $('#notice-link');
  if (link) {
    a.href = link.href;
    a.textContent = link.text;
  }
  show(a, !!link);
  show($('#notice'), true);
}

function onStatus(s) {
  const [cls, text] = PILL[s] || PILL.connecting;
  $('#status-pill').className = `status status-compact ${cls}`;
  $('#status-text').textContent = text;

  const banner = $('#conn-banner');
  let bannerText = '';
  if (s === 'not-live' || s === 'unavailable') {
    const wasLive = everState;
    everState = false;
    pub = null;
    show($('#main'), false);
    closeBoost();
    const back = backPath ? { href: backPath, text: 'Sledeći nastup' } : null;
    if (s === 'unavailable') setNotice('record', 'Trenutno nedostupno', 'Predlozi pesama trenutno ne rade.', false, back);
    else if (wasLive) setNotice('record', 'Nastup je završen', 'Hvala što si bio sa nama.', false, back);
    else setNotice('record', 'DJ trenutno ne nastupa', backPath ? 'Stranica lokala se sama uključuje kad krene svirka.' : '', false, back);
    // Sa stalnog QR-a: vrati gosta na stranicu lokala, koja čeka sledeći nastup.
    if (backPath && !wasLive) setTimeout(() => location.replace(backPath + (tableFromUrl ? `?sto=${tableFromUrl}` : '')), 4000);
  } else if (s === 'connected') {
    if (everState) show($('#notice'), false);
  } else if (!everState) {
    if (s === 'server-down') setNotice('wifi-off', 'Nema veze', 'Proveri internet na telefonu. Pokušavam ponovo.');
    else setNotice('record', 'Povezivanje…', '', true);
  } else {
    if (s === 'reconnecting') bannerText = 'Veza prekinuta, pokušavam ponovo…';
    else if (s === 'server-down') bannerText = 'Nema veze. Pokušavam ponovo…';
    else if (s === 'connecting') bannerText = 'Povezivanje…';
  }
  banner.textContent = bannerText;
  show(banner, !!bannerText);
  if (s !== 'connected') failAllPending('Veza je prekinuta. Probaj ponovo za koji trenutak.');
  if (pub) renderAll();
}

// ---------------------------------------------------------------------------
// poruke od DJ-a
// ---------------------------------------------------------------------------

function onMessage(d) {
  if (!d || typeof d !== 'object') return;
  if (d.t === 'me') {
    if (d.me && typeof d.me === 'object') {
      me = d.me;
      if (pub && pub.on) renderAll();
    }
    return;
  }
  if (d.t === 'state') {
    if (typeof d.seq === 'number') {
      if (d.seq < lastSeq) return; // stariji paket
      lastSeq = d.seq;
    }
    if (!d.s || typeof d.s !== 'object' || !Array.isArray(d.s.q)) return;
    // Lično stanje se menja samo uz moje zahteve, pa još sadrži pesmu koju je DJ upravo pustio.
    const prevMe = me;
    const prevNp = pub && pub.np ? pub.np.i : null;
    const hadState = everState;
    pub = d.s;
    for (const [id, o] of Array.from(optimistic)) {
      if (o.settled || !pub.q.some((x) => x.i === id)) optimistic.delete(id);
    }
    if (!pub.on) return;
    everState = true;
    if (hadState) announceMine(prevMe, prevNp);
    show($('#notice'), false);
    show($('#main'), true);
    renderAll();
  } else if (d.t === 'res') {
    const fn = pending.get(d.rid);
    if (fn) fn({ ok: !!d.ok, msg: typeof d.msg === 'string' ? d.msg : '' });
  }
}

/** Kad DJ pusti pesmu koju je gost predložio ili za nju glasao. */
function announceMine(prevMe, prevNp) {
  const np = pub.np;
  if (!np || !np.i || np.i === prevNp || !prevMe) return;
  const mine = Array.isArray(prevMe.mine) && prevMe.mine.indexOf(np.i) !== -1;
  const voted = Array.isArray(prevMe.votes) && prevMe.votes.indexOf(np.i) !== -1;
  if (!mine && !voted) return;
  snackbar(mine ? `Sada svira tvoja pesma: ${np.t}` : `Sada svira pesma za koju si glasao: ${np.t}`, { timeout: 6000 });
  buzz([70, 50, 70]);
}

// ---------------------------------------------------------------------------
// prikaz
// ---------------------------------------------------------------------------

function renderAll() {
  if (!pub) return;
  const name = typeof pub.name === 'string' && pub.name ? pub.name : 'DJ Želje';
  $('#venue').textContent = name;
  document.title = `${name} · Predloži pesmu`;
  $('#table-label').textContent = table ? `Sto ${table}` : '';
  show($('#paused-banner'), !!pub.p);
  renderNow();
  renderQueue();
  renderLeader();
  renderLimits();
  if (searchResults) renderResults();
  const off = !connected();
  for (const b of document.querySelectorAll('#main button')) {
    if (!b.dataset.pending) b.disabled = off;
  }
}

function renderNow() {
  const np = pub.np;
  $('#now-box').classList.toggle('is-idle', !np);
  if (!np) {
    render($('#now-playing'), h('p', { class: 'now-empty' }, pub.q.length ? 'Još ništa nije pušteno.' : 'Još ništa. Predloži prvu pesmu.'));
    return;
  }
  render($('#now-playing'),
    h('div', { class: 'song' },
      coverEl(np.c, np.a),
      h('div', { class: 'song-text' },
        h('div', { class: 'now-title' }, String(np.t)),
        h('div', { class: 'song-artist' }, String(np.a)))));
}

function renderQueue() {
  const ol = $('#queue');
  const mineIds = me && Array.isArray(me.mine) ? me.mine : [];
  $('#queue-count').textContent = `${pub.n || 0} / ${(pub.lim && pub.lim.max) || L.LIMITS.MAX_QUEUE}`;
  if (!pub.q.length) {
    render(ol, h('li', { class: 'empty' }, icon('record'), 'Lista je prazna. Budi prvi.'));
    return;
  }
  const before = measure(ol);
  render(ol, pub.q.map((it, idx) => {
    const v = voteView(it);
    const isMine = mineIds.indexOf(it.i) !== -1;
    const voteBtn = h('button', {
      class: 'btn btn-vote',
      type: 'button',
      'aria-pressed': v.on ? 'true' : 'false',
      'aria-label': `${v.on ? 'Povuci glas' : 'Glasaj'} za ${it.t} (${v.count} ${plural(v.count, 'glas', 'glasa', 'glasova')})`,
      dataset: { action: 'vote', id: it.i, on: v.on ? '0' : '1' },
    }, icon('up'), h('span', { class: 'vote-count' }, String(v.count)));
    const boostBtn = it.b ? null : h('button', {
      class: 'btn btn-bolt',
      type: 'button',
      'aria-label': `Super Boost za ${it.t}`,
      dataset: { action: 'boost', id: it.i },
    }, icon('bolt'));
    return h('li', { class: `qrow${it.b ? ' is-boost' : ''}${isMine ? ' is-mine' : ''}`, dataset: { id: it.i } },
      h('span', { class: 'qpos' }, pad2(idx + 1)),
      h('div', { class: 'song-text' },
        h('div', { class: 'song-title' }, String(it.t), it.b ? ' ' : '', it.b ? h('span', { class: 'badge badge-boost' }, 'Boost') : null),
        h('div', { class: 'song-artist' }, String(it.a), isMine ? h('span', { class: 'tag tag-mine' }, 'tvoj predlog') : null),
        it.d ? h('div', { class: 'ded-line' }, String(it.d)) : null),
      h('div', { class: 'qrow-actions' }, boostBtn, voteBtn));
  }));
  flip(ol, before);
}

/** Pozicije redova pre novog prikaza (za animaciju pomeranja). */
function measure(ol) {
  const out = new Map();
  if (reduceMotion.matches || document.body.classList.contains('is-searching')) return out;
  for (const li of ol.children) if (li.dataset && li.dataset.id) out.set(li.dataset.id, li.getBoundingClientRect().top);
  return out;
}

/** Pesma koja promeni mesto klizne sa starog na novo, da gost vidi efekat glasa. */
function flip(ol, before) {
  if (!before.size) return;
  for (const li of ol.children) {
    const id = li.dataset && li.dataset.id;
    if (!id || !before.has(id) || typeof li.animate !== 'function') continue;
    const dy = before.get(id) - li.getBoundingClientRect().top;
    if (Math.abs(dy) < 2) continue;
    li.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 320, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
    if (dy > 0) li.animate([{ backgroundColor: 'rgba(255, 90, 46, 0.14)' }, { backgroundColor: 'transparent' }], { duration: 900, easing: 'ease-out' });
  }
}

let voteToken = 0;

async function castVote(id, on) {
  voteToken += 1;
  const cur = pub && pub.q.find((x) => x.i === id);
  const mark = { on, settled: false, token: voteToken, base: cur ? cur.v : undefined };
  optimistic.set(id, mark);
  buzz(12);
  renderAll();
  const res = await request({ t: 'vote', id, on });
  // Ako je gost u međuvremenu ponovo kliknuo, važi novija namera.
  if (optimistic.get(id) !== mark) return;
  if (res.ok) {
    mark.settled = true;
  } else {
    optimistic.delete(id);
    toast(res);
  }
  if (pub) renderAll();
}

function renderLeader() {
  const ol = $('#leader');
  const rows = Array.isArray(pub.tb) ? pub.tb : [];
  if (!rows.length) {
    render(ol, h('li', { class: 'empty' }, 'Kad DJ pusti pesmu, svaki glas za nju je bod za tvoj sto.'));
    return;
  }
  const top = rows.slice(0, 5);
  const myIdx = rows.findIndex(([t]) => t === table);
  if (myIdx >= 5) top.push(rows[myIdx]);
  render(ol, top.map(([t, pts]) => {
    const rank = rows.findIndex(([x]) => x === t) + 1;
    return h('li', { class: t === table ? 'mine' : '' },
      h('span', { class: 'rank' }, String(rank)),
      h('span', null, `Sto ${t}`, t === table ? h('span', { class: 'tag' }, 'tvoj') : null),
      h('span', { class: 'pts' }, `${pts} ${plural(pts, 'bod', 'boda', 'bodova')}`));
  }));
}

function renderLimits() {
  const el = $('#limit-info');
  if (pub.p) {
    el.textContent = 'Predlozi su pauzirani';
    return;
  }
  if (!me) {
    el.textContent = '';
    return;
  }
  if (me.left > 0) {
    el.textContent = `Još ${me.left} ${plural(me.left, 'predlog', 'predloga', 'predloga')} ovog sata`;
  } else {
    el.textContent = `Sledeći predlog za ${L.formatWait(me.wait || 60000)}`;
  }
}

// ---------------------------------------------------------------------------
// pretraga i predlog
// ---------------------------------------------------------------------------

function setSearching(on) {
  document.body.classList.toggle('is-searching', on);
  show($('#search-clear'), on);
}

function endSearch() {
  $('#search').value = '';
  searchResults = null;
  liveSearch.reset();
  setSearching(false);
}

const liveSearch = createLiveSearch((state, results) => {
  const st = $('#search-state');
  const ul = $('#results');
  if (state === 'idle') {
    st.textContent = '';
    render(ul);
  } else if (state === 'loading') {
    st.textContent = 'Tražim…';
  } else if (state === 'empty') {
    st.textContent = 'Ništa nije pronađeno. Upiši pesmu ručno.';
    render(ul);
    $('#manual').open = true;
  } else if (state === 'error') {
    st.textContent = 'Pretraga ne radi. Upiši pesmu ručno.';
    render(ul);
    $('#manual').open = true;
  } else {
    st.textContent = '';
    searchResults = results;
    renderResults();
    return;
  }
  searchResults = null;
});

function renderResults() {
  const ul = $('#results');
  if (!searchResults) return;
  const q = pub && Array.isArray(pub.q) ? pub.q : [];
  render(ul, searchResults.map((song) => {
    const m = L.queueMatch(q, song);
    let actions;
    if (m) {
      const v = voteView(m.item);
      actions = h('div', { class: 'qrow-actions' },
        m.item.b ? null : h('button', { class: 'btn btn-small btn-bolt', type: 'button', 'aria-label': `Super Boost za ${m.item.t}`, onclick: () => openBoost({ id: m.item.i }, `${m.item.a} — ${m.item.t}`) }, icon('bolt')),
        v.on
          ? h('button', { class: 'btn btn-small btn-vote', type: 'button', 'aria-pressed': 'true', 'aria-label': `Povuci glas za ${m.item.t}`, onclick: () => castVote(m.item.i, false) }, icon('up'), h('span', { class: 'vote-count' }, String(v.count)))
          : h('button', { class: 'btn btn-small btn-ghost', type: 'button', onclick: () => castVote(m.item.i, true) }, icon('up'), 'Glasaj'));
    } else {
      actions = h('div', { class: 'qrow-actions' },
        h('button', { class: 'btn btn-small btn-bolt', type: 'button', 'aria-label': `Super Boost za ${song.title}`, onclick: () => openBoost({ song }, `${song.artist} — ${song.title}`) }, icon('bolt')),
        h('button', { class: 'btn btn-small btn-ghost', type: 'button', onclick: (e) => propose(song, e.currentTarget) }, 'Predloži'));
    }
    return h('li', { class: `result${m ? ' is-queued' : ''}` },
      coverEl(song.cover, song.artist),
      h('div', { class: 'song-text' },
        h('div', { class: 'song-title' }, song.title),
        h('div', { class: 'song-artist' }, song.artist),
        m ? h('div', { class: 'on-list' }, `Već je na listi, ${m.pos}. mesto`) : null),
      actions);
  }));
  for (const b of ul.querySelectorAll('button')) b.disabled = !connected();
}

async function propose(song, btn) {
  const res = await busy(btn, () => request({ t: 'propose', song }));
  toast(res);
  if (res.ok) endSearch();
  return res;
}

function manualSong() {
  const artist = L.cleanText($('#manual-artist').value);
  const title = L.cleanText($('#manual-title').value);
  if (!artist || !title) {
    snackbar('Upiši i izvođača i naziv pesme.', { tone: 'tone-err' });
    return null;
  }
  return { artist, title };
}

// ---------------------------------------------------------------------------
// Super Boost
// ---------------------------------------------------------------------------

function renderDedications() {
  const box = $('#ded-options');
  render(box, L.DEDICATIONS.filter((d) => !d.needsTable || table).map((d) => {
    const text = d.id === 'none' ? 'Bez posvete' : L.dedicationText(d.id, table);
    return h('label', { class: 'ded-option' },
      h('input', { type: 'radio', name: 'ded', value: d.id, checked: d.id === 'none' }),
      h('span', null, text));
  }));
}

function openBoost(target, label) {
  boostTarget = target;
  $('#boost-song').textContent = label;
  $('#boost-code').value = '';
  $('#boost-msg').textContent = '';
  renderDedications();
  show($('#boost-sheet'), true);
  $('#boost-code').focus();
}

function closeBoost() {
  boostTarget = null;
  show($('#boost-sheet'), false);
}

async function sendBoost(e) {
  e.preventDefault();
  if (!boostTarget) return;
  const code = $('#boost-code').value;
  if (!L.normalizeCode(code)) {
    $('#boost-msg').textContent = 'Upiši kod sa kupona.';
    return;
  }
  const checked = document.querySelector('input[name="ded"]:checked');
  const ded = checked ? checked.value : 'none';
  const msg = { t: 'boost', code: code.slice(0, 20), ded };
  if (boostTarget.id) msg.id = boostTarget.id;
  else msg.song = boostTarget.song;
  const res = await busy($('#boost-send'), () => request(msg));
  if (res.ok) {
    closeBoost();
    toast(res);
    if (msg.song) {
      endSearch();
      $('#manual-artist').value = '';
      $('#manual-title').value = '';
    }
  } else {
    $('#boost-msg').textContent = res.msg || 'Boost nije uspeo.';
  }
}

// ---------------------------------------------------------------------------
// sto
// ---------------------------------------------------------------------------

function setupTable() {
  const sel = $('#table-select');
  if (tableFromUrl) {
    show($('#table-field'), false);
    return;
  }
  sel.appendChild(h('option', { value: '' }, 'Bez stola'));
  for (let i = 1; i <= L.LIMITS.MAX_TABLE; i++) sel.appendChild(h('option', { value: String(i) }, `Sto ${i}`));
  sel.value = table ? String(table) : '';
  sel.addEventListener('change', () => {
    table = parseTable(sel.value);
    store.set('djz_table', table);
    if (net && net.connected) net.sendHello();
    if (pub) renderAll();
  });
}

// ---------------------------------------------------------------------------
// start
// ---------------------------------------------------------------------------

function wire() {
  $('#search').addEventListener('input', (e) => {
    setSearching(e.target.value.trim().length > 0);
    liveSearch.input(e.target.value);
  });
  $('#search-clear').addEventListener('click', () => {
    endSearch();
    $('#search').focus();
  });
  $('#manual').addEventListener('toggle', () => show($('#manual-form'), $('#manual').open));
  $('#manual-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const song = manualSong();
    if (!song) return;
    const res = await propose(song, $('#manual-send'));
    if (res.ok) {
      $('#manual-artist').value = '';
      $('#manual-title').value = '';
    }
  });
  $('#manual-boost').addEventListener('click', () => {
    const song = manualSong();
    if (song) openBoost({ song }, `${song.artist} — ${song.title}`);
  });
  $('#queue').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn || !pub) return;
    const id = btn.dataset.id;
    if (btn.dataset.action === 'boost') {
      const it = pub.q.find((x) => x.i === id);
      if (it) openBoost({ id }, `${it.a} — ${it.t}`);
      return;
    }
    if (btn.dataset.action === 'vote') castVote(id, btn.dataset.on === '1');
  });
  $('#boost-form').addEventListener('submit', sendBoost);
  $('#boost-cancel').addEventListener('click', closeBoost);
  $('#boost-close').addEventListener('click', closeBoost);
  $('#boost-sheet').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeBoost();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && boostTarget) closeBoost();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && net) net.wake();
  });
}

function init() {
  if (!UUID_RE.test(sessionId)) {
    $('#status-pill').className = 'status status-compact st-err';
    $('#status-text').textContent = 'Neispravan link';
    setNotice('qr', 'Link nije ispravan', 'Skeniraj ponovo QR kod sa stola.', false, backPath ? { href: backPath, text: 'Stranica lokala' } : null);
    return;
  }
  $('#table-label').textContent = table ? `Sto ${table}` : '';
  setupTable();
  wire();
  fullscreenOnFirstTap();
  setNotice('record', 'Povezivanje…', '', true);
  net = new ClientNet({ sessionId, role: 'guest', table: () => table || null });
  net.on('status', onStatus);
  net.on('message', onMessage);
  net.on('libError', () => showFatal('Ne mogu da učitam aplikaciju', libErrorText()));
  net.start();
}

init();
