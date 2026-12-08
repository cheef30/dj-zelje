// js/ui-dj.js — DJ panel (host).
import { h, $, show, render, clear, snackbar, confirmBox, fmtTime, fmtDate, copyText, icon } from './dom.js';
import { createStore, randInt } from './storage.js';
import { acquireTabLock } from './tablock.js';
import { Host, CloudHost } from './host.js';
import { getClient, currentSession, rpc } from './net.js';
import { startDemo } from './demo.js';
import { loadQr, qrSvg } from './qr.js';
import { libErrorText } from './loader.js';
import * as L from './logic.js';
import { fullscreenOnFirstTap } from './fullscreen.js';

const params = new URLSearchParams(location.search);
const DEMO = params.get('demo') === '1';

const store = createStore({ memoryOnly: DEMO, onProblem: () => show($('#storage-warning')) });

let host = null;
let demo = null;
let sb = null;
let home = null; // dj_home(): profil, organizacije, aktivni i prethodni nastupi
let signedIn = false;
let wakeLock = null;
let renderQueued = false;
let pointerHeld = false;
let qrFor = '';
let queueRendered = false;
const openMenus = new Set();
const seenIds = new Set();
let unseen = 0;

// ---------------------------------------------------------------------------
// pomoćne
// ---------------------------------------------------------------------------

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

function coverEl(md5, label, cls = 'cover') {
  const url = L.coverUrl(md5, 112);
  if (url) return h('img', { class: cls, src: url, alt: '', loading: 'lazy', width: 48, height: 48, referrerpolicy: 'no-referrer' });
  return h('span', { class: cls, 'aria-hidden': 'true' }, (label || '?').trim().charAt(0).toUpperCase() || '♪');
}

/** Stalna adresa za goste: /a/<organizacija>[/<lokacija>] (isti QR svake večeri). */
function guestLink() {
  const st = host && host.state;
  if (!st || !st.org) return '';
  return `${location.origin}/a/${st.org.slug}${st.location ? `/${st.location.slug}` : ''}`;
}

function setButton(btn, iconName, text) {
  render(btn, icon(iconName), h('span', null, text));
}

// ---------------------------------------------------------------------------
// status veze
// ---------------------------------------------------------------------------

const STATUS = {
  idle: ['st-idle', 'Nastup nije počeo'],
  login: ['st-idle', 'Prijava'],
  connecting: ['st-warn', 'Povezivanje…'],
  live: ['st-ok', 'Uživo'],
  reconnecting: ['st-warn', 'Ponovno povezivanje…'],
  'server-down': ['st-err', 'Nema veze'],
  ended: ['st-idle', 'Nastup je završen'],
  'lib-error': ['st-err', 'Biblioteka nije učitana'],
};

const PROBLEM = {
  'server-down': 'Nema veze sa serverom. Pokušavam ponovo automatski. Gosti i dalje šalju predloge.',
  reconnecting: 'Veza sa serverom je prekinuta. Pokušavam ponovo automatski.',
  'lib-error': `Ne mogu da učitam biblioteku za povezivanje. ${libErrorText()}`,
};

function renderStatus() {
  if (!host) return;
  const s = host.active ? host.netStatus : (!DEMO && !signedIn ? 'login' : 'idle');
  const [cls, text] = STATUS[s] || STATUS.idle;
  const pill = $('#status-pill');
  pill.className = `status ${cls}`;
  let label = text;
  if (s === 'live') {
    const p = host.people();
    label += ` · ${p.guests} ${plural(p.guests, 'gost', 'gosta', 'gostiju')}`;
    if (p.tv) label += ' · TV';
  }
  if (DEMO && host.active && demo) {
    // Simulirani gosti nisu na mreži, pa ih brojimo posebno.
    const p = host.people();
    pill.className = 'status st-ok';
    label = `Demo · ${demo.count} simuliranih gostiju`;
    if (p.guests) label += ` + ${p.guests} ${plural(p.guests, 'pravi', 'prava', 'pravih')}`;
  }
  $('#status-text').textContent = label;

  const problem = host.active ? PROBLEM[s] : null;
  let msg = problem || '';
  if (msg && s === 'server-down' && navigator.onLine === false) msg = 'Nema interneta. Nastavljam čim se veza vrati.';
  if (DEMO && msg) msg = `Demo radi i bez interneta. Za prave telefone: ${msg}`;
  $('#net-problem-text').textContent = msg;
  show($('#net-problem'), !!msg);
  show($('#net-retry'), s === 'server-down' || s === 'lib-error');
  scheduleRender();
}

// ---------------------------------------------------------------------------
// renderovanje
// ---------------------------------------------------------------------------

function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  const run = () => {
    if (pointerHeld) {
      setTimeout(run, 120);
      return;
    }
    renderQueued = false;
    renderAll();
  };
  if (document.visibilityState === 'hidden') setTimeout(run, 250);
  else requestAnimationFrame(run);
}

const BASE_TITLE = DEMO ? 'Demo · DJ panel · DJ Želje' : 'DJ panel · DJ Želje';

/** „(3) DJ panel”: posvete na čekanju + nove pesme dok je tab bio u pozadini. */
function renderTitle(st) {
  const pendingDed = st.active ? st.queue.filter((x) => x.ded && x.ded.status === 'pending').length : 0;
  const n = pendingDed + unseen;
  document.title = n ? `(${n}) ${BASE_TITLE}` : BASE_TITLE;
}

function renderAll() {
  const st = host.state;
  const live = !!(st && st.active);
  if (st) renderTitle(st);
  else document.title = BASE_TITLE;
  $('#top-name').textContent = (live && st.name) || 'DJ Želje';
  $('#top-sub').textContent = DEMO ? 'DJ panel · demo' : (live && st.org ? st.org.name : 'DJ panel');
  show($('#live'), live);
  show($('#tools'), live);
  if (!live) {
    renderSetup();
    return;
  }
  show($('#setup'), false);
  show($('#login'), false);
  renderNow(st);
  renderQueue(st);
  renderControls(st);
  renderStats(st);
  renderHistory(st);
  renderShare();
}

function renderNow(st) {
  const box = $('#now-playing');
  const np = st.nowPlaying;
  $('#now-box').classList.toggle('is-idle', !np);
  if (!np) {
    render(box, h('p', { class: 'now-empty' }, 'Još ništa nije pušteno.'));
    return;
  }
  render(box,
    h('div', { class: 'song' },
      coverEl(np.cover, np.artist, 'cover cover-lg'),
      h('div', { class: 'song-text' },
        h('div', { class: 'now-title' }, np.title),
        h('div', { class: 'song-artist' }, np.artist),
        h('div', { class: 'np-meta' }, `Pušteno u ${fmtTime(np.at)}`, np.boosted ? ' · boost' : ''))));
}

function itemSignature(item) {
  const ded = item.ded ? `${item.ded.status}|${item.ded.text}` : '';
  return [item.id, L.voteCount(item), L.itemTables(item).join(','), item.boostAt, item.boostTable, ded, item.cover].join('#');
}

function buildItem(item, isNew) {
  const votes = L.voteCount(item);
  const tables = L.itemTables(item);
  const li = h('li', { class: `dj-item${item.boostAt ? ' is-boost' : ''}${isNew ? ' is-new' : ''}`, dataset: { id: item.id, sig: itemSignature(item) } });
  const head = h('div', { class: 'song' },
    h('span', { class: 'qpos' }, ''),
    coverEl(item.cover, item.artist),
    h('div', { class: 'song-text' },
      h('div', { class: 'song-title' }, item.title, item.boostAt ? ' ' : '', item.boostAt ? h('span', { class: 'badge badge-boost' }, 'Boost') : null),
      h('div', { class: 'song-artist' }, item.artist),
      h('div', { class: 'dj-meta' },
        h('span', { class: 'dj-votes' }, icon('up'), `${votes} ${plural(votes, 'glas', 'glasa', 'glasova')}`),
        h('span', null, icon('users'), tables.length ? `${tables.length === 1 ? 'sto' : 'stolovi'} ${tables.join(', ')}` : 'bez stola'),
        h('span', null, icon('clock'), fmtTime(item.at)))));
  li.appendChild(head);

  if (item.ded) {
    const who = item.ded.table ? `Posveta, sto ${item.ded.table}` : 'Posveta';
    const pending = item.ded.status === 'pending';
    const dedBox = h('div', { class: `dj-ded${pending ? '' : ' is-done'}` },
      h('div', null, h('strong', null, `${who}: `), item.ded.text));
    if (pending) {
      dedBox.appendChild(h('div', { class: 'row' },
        h('button', { class: 'btn btn-small btn-boost', type: 'button', dataset: { action: 'ded-ok', id: item.id } }, icon('tv'), 'Prikaži na TV-u'),
        h('button', { class: 'btn btn-small btn-ghost', type: 'button', dataset: { action: 'ded-no', id: item.id } }, 'Odbij posvetu')));
    } else {
      const ok = item.ded.status === 'approved';
      dedBox.appendChild(h('div', { class: 'ded-state' }, icon(ok ? 'tv' : 'x'), ok ? 'Prikazano na TV-u' : 'Posveta odbijena'));
    }
    li.appendChild(dedBox);
  }

  const menu = h('details', { class: 'more', dataset: { menu: item.id } },
    h('summary', { 'aria-label': 'Još opcija' }, icon('more')),
    h('div', { class: 'more-menu' },
      h('button', { class: 'btn btn-small btn-ghost', type: 'button', dataset: { action: 'ban-song', id: item.id } }, icon('ban'), 'Zabrani ovu pesmu'),
      h('button', { class: 'btn btn-small btn-ghost', type: 'button', dataset: { action: 'ban-artist', id: item.id } }, icon('ban'), 'Zabrani izvođača')));
  if (openMenus.has(item.id)) menu.open = true;
  menu.addEventListener('toggle', () => {
    if (menu.open) openMenus.add(item.id);
    else openMenus.delete(item.id);
  });

  li.appendChild(h('div', { class: 'dj-actions' },
    h('button', { class: 'btn btn-play', type: 'button', dataset: { action: 'played', id: item.id }, 'aria-label': `Pušteno: ${item.title}` }, icon('check'), 'Pušteno'),
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn btn-reject', type: 'button', dataset: { action: 'reject', id: item.id }, 'aria-label': `Odbij: ${item.title}` }, icon('x'), 'Odbij'),
    menu));
  return li;
}

function renderQueue(st) {
  const ol = $('#queue');
  const sorted = L.sortQueue(st.queue);
  $('#queue-count').textContent = `${sorted.length} / ${L.LIMITS.MAX_QUEUE}`;
  show($('#paused-badge'), st.paused);
  if (!sorted.length) {
    for (const id of Array.from(openMenus)) openMenus.delete(id);
    render(ol, h('li', { class: 'empty' }, icon('record'), st.paused ? 'Predlozi su pauzirani.' : 'Još nema predloga.'));
    queueRendered = true;
    return;
  }
  // Keyed: postojeći elementi se zadržavaju ako se pesma nije promenila (da se klik ne izgubi).
  const existing = {};
  for (const li of Array.from(ol.children)) if (li.dataset && li.dataset.id) existing[li.dataset.id] = li;
  const keep = new Set();
  sorted.forEach((item, idx) => {
    let li = existing[item.id];
    if (!li || li.dataset.sig !== itemSignature(item)) {
      const isNew = queueRendered && !seenIds.has(item.id);
      if (isNew && document.visibilityState === 'hidden') unseen += 1;
      const fresh = buildItem(item, isNew);
      if (li) ol.replaceChild(fresh, li);
      li = fresh;
    }
    seenIds.add(item.id);
    li.querySelector('.qpos').textContent = pad2(idx + 1);
    const playBtn = li.querySelector('button[data-action="played"]');
    if (idx === 0) {
      playBtn.setAttribute('aria-keyshortcuts', 'Enter');
      playBtn.title = 'Pušteno (Enter)';
    } else {
      playBtn.removeAttribute('aria-keyshortcuts');
      playBtn.removeAttribute('title');
    }
    keep.add(li);
    const at = ol.children[idx];
    if (at !== li) ol.insertBefore(li, at || null);
  });
  for (const li of Array.from(ol.children)) if (!keep.has(li)) ol.removeChild(li);
  for (const id of Array.from(openMenus)) if (!st.queue.some((x) => x.id === id)) openMenus.delete(id);
  queueRendered = true;
}

function renderControls(st) {
  const btn = $('#pause-btn');
  setButton(btn, st.paused ? 'play' : 'pause', st.paused ? 'Nastavi predloge' : 'Pauza');
  btn.setAttribute('aria-pressed', st.paused ? 'true' : 'false');
  btn.title = st.paused ? 'Nastavi predloge (P)' : 'Pauza predloga (P)';
  const sel = $('#max-per-hour');
  if (document.activeElement !== sel) sel.value = String(st.settings.maxPerHour);
  const range = $('#cooldown');
  if (document.activeElement !== range) range.value = String(st.settings.cooldownMin);
  $('#cooldown-out').textContent = `${range.value} min`;
  const list = $('#ban-list');
  clear(list);
  st.banned.forEach((b, i) => {
    list.appendChild(h('li', null,
      h('span', null, icon('ban'), b.type === 'artist' ? `${b.label}` : `${b.label} (pesma)`),
      h('button', { class: 'btn btn-small btn-quiet', type: 'button', dataset: { action: 'unban', index: String(i) } }, 'Ukloni')));
  });
}

function renderStats(st) {
  const s = L.sessionStats(st);
  const stat = (num, label) => h('div', { class: 'stat' }, h('div', { class: 'stat-num' }, String(num)), h('div', { class: 'stat-label' }, label));
  render($('#stats'),
    stat(s.guests, plural(s.guests, 'gost', 'gosta', 'gostiju')),
    stat(s.proposals, plural(s.proposals, 'predlog', 'predloga', 'predloga')),
    stat(s.played, plural(s.played, 'puštena', 'puštene', 'puštenih')),
    stat(s.boosts, plural(s.boosts, 'boost', 'boosta', 'boostova')),
    h('div', { class: 'stat stat-wide' },
      h('div', { class: 'stat-num' }, s.topTable ? `Sto ${s.topTable.table}` : '—'),
      h('div', { class: 'stat-label' }, s.topTable ? `sto večeri · ${s.topTable.points} ${plural(s.topTable.points, 'bod', 'boda', 'bodova')}` : 'sto večeri')));
}

function renderHistory(st) {
  const ol = $('#history');
  if (!st.history.length) {
    render(ol, h('li', { class: 'empty' }, 'Još nema puštenih pesama.'));
    return;
  }
  render(ol, st.history.slice(0, 100).map((x) =>
    h('li', { class: 'qrow' },
      h('span', { class: 'small muted nowrap num' }, fmtTime(x.at)),
      h('div', { class: 'song-text' },
        h('div', { class: 'song-title' }, x.title),
        h('div', { class: 'song-artist' }, `${x.artist} · ${x.votes} ${plural(x.votes, 'glas', 'glasa', 'glasova')}`)))));
}

function renderShare() {
  if (DEMO) {
    // Demo radi samo na ovom uređaju (bez servera): nema linka za telefone.
    show($('#share-sec'), false);
    show($('#open-qr'), false);
    show($('#copy-guest'), false);
    $('#open-tv').href = './tv.html?demo=1';
    return;
  }
  const st = host.state;
  const link = guestLink();
  if (!link) return;
  $('#guest-link').textContent = link;
  $('#open-tv').href = `./tv.html?s=${encodeURIComponent(host.sessionId)}`;
  const q = new URLSearchParams({ org: st.org.slug, ime: st.location ? `${st.org.name} · ${st.location.name}` : st.org.name });
  if (st.location) q.set('loc', st.location.slug);
  $('#open-qr').href = `./qr.html?${q}`;
  if (qrFor !== link) {
    qrFor = link;
    loadQr().then(
      () => render($('#guest-qr'), qrSvg(link, { label: 'QR kod za goste' })),
      () => render($('#guest-qr'), h('p', { class: 'small msg-err' }, 'QR kod nije učitan. Link radi.')),
    );
  }
}

const LAST_START = 'djz_last_start';

function lastStart() {
  try {
    return JSON.parse(localStorage.getItem(LAST_START) || '{}') || {};
  } catch (e) {
    return {};
  }
}

function fillLocations() {
  const orgs = (home && home.orgs) || [];
  const org = orgs.find((o) => o.id === $('#setup-org').value) || orgs[0];
  const sel = $('#setup-loc');
  const prev = sel.value || lastStart().loc || '';
  render(sel, h('option', { value: '' }, 'Bez lokacije'),
    ...((org && org.locations) || []).map((l) => h('option', { value: l.id }, l.name)));
  if (Array.from(sel.options).some((o) => o.value === prev)) sel.value = prev;
  show($('#setup-loc-field'), !!(org && org.locations && org.locations.length));
}

/** Ekran pre nastupa: prijava ili izbor organizacije, lokacije i naziva. */
function renderSetup() {
  if (DEMO) return;
  show($('#login'), !signedIn);
  show($('#setup'), signedIn && !!home);
  if (!signedIn || !home) return;
  const profile = home.profile;
  const orgs = home.orgs || [];
  const sel = $('#setup-org');
  if (sel.options.length !== orgs.length || Array.from(sel.options).some((o, i) => o.value !== orgs[i].id)) {
    render(sel, orgs.map((o) => h('option', { value: o.id }, o.name)));
    const last = lastStart().org;
    if (last && orgs.some((o) => o.id === last)) sel.value = last;
    fillLocations();
  }
  show($('#setup-org-field'), orgs.length > 1);
  let blocker = '';
  if (!profile) blocker = 'Ovaj nalog nema DJ profil. Javi se administratoru.';
  else if (profile.status !== 'active') blocker = 'Nalog je blokiran. Javi se administratoru.';
  else if (!orgs.length) blocker = 'Nisi član nijedne organizacije. Javi se administratoru.';
  $('#setup-who').textContent = profile ? profile.name : '';
  setupError(blocker);
  $('#setup-btn').disabled = !!blocker;
  const list = home.recent || [];
  show($('#archive-box'), list.length > 0);
  render($('#archive-list'), list.map((a) =>
    h('li', { class: 'qrow' },
      h('div', { class: 'song-text' },
        h('div', { class: 'song-title' }, `${fmtDate(a.startedAt)} · ${a.name || 'Nastup'}`),
        h('div', { class: 'song-artist' }, `${a.org} · ${a.played} puštenih · ${a.proposals} predloga`)))));
}

function setupError(text) {
  const el = $('#setup-error');
  el.textContent = text || '';
  show(el, !!text);
}

function loginError(text) {
  const el = $('#login-error');
  el.textContent = text || '';
  show(el, !!text);
}

async function loadHome() {
  const session = await currentSession(sb);
  signedIn = !!(session && session.user && !session.user.is_anonymous);
  home = null;
  if (signedIn) {
    const { data, error } = await rpc(sb, 'dj_home');
    if (error || !data || !data.ok) {
      signedIn = !!(data && data.ok === false) ? false : signedIn;
      home = { profile: null, orgs: [], recent: [] };
      renderStatus();
      renderAll();
      setupError('Nema veze sa serverom. Osveži stranicu za par sekundi.');
      return;
    }
    home = data;
    if (home.live && (!host.sessionId || host.sessionId !== home.live)) {
      host.attach(home.live);
      requestWakeLock();
    }
  }
  renderStatus();
  renderAll();
}

// ---------------------------------------------------------------------------
// akcije
// ---------------------------------------------------------------------------

function playWithUndo(id) {
  const snap = host.played(id);
  if (!snap) return;
  snackbar(`Pušteno: ${snap.item.artist} — ${snap.item.title}`, {
    action: 'Poništi',
    timeout: 5000,
    onAction: async () => {
      if (await host.undoPlayed(snap)) snackbar('Vraćeno na listu.');
      else snackbar('Ne može da se vrati, posle nje je puštena druga pesma.', { tone: 'tone-err' });
    },
  });
}

/** Prečice za laptop: Enter = Pušteno za prvu pesmu, P = pauza predloga. */
function onShortcut(e) {
  if (!host || !host.state || !host.state.active || e.defaultPrevented || e.repeat) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (t && t.closest && t.closest('input, textarea, select, button, a, summary, [contenteditable], .modal-overlay')) return;
  if (document.querySelector('.modal-overlay:not([hidden])')) return;
  if (e.key === 'Enter') {
    const first = L.sortQueue(host.state.queue)[0];
    if (!first) return;
    e.preventDefault();
    playWithUndo(first.id);
  } else if (e.key === 'p' || e.key === 'P') {
    e.preventDefault();
    togglePause();
  }
}

async function onQueueClick(e) {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const id = btn.dataset.id;
  const item = L.findItem(host.state, id);
  switch (btn.dataset.action) {
    case 'played':
      if (item) playWithUndo(id);
      break;
    case 'reject': {
      const snap = item ? host.reject(id) : null;
      if (snap) {
        snackbar(`Odbijeno: ${snap.item.artist} — ${snap.item.title}`, {
          action: 'Poništi',
          timeout: 5000,
          onAction: async () => {
            const ok = await host.undoReject(snap);
            snackbar(ok ? 'Vraćeno na listu.' : 'Ista pesma je već ponovo na listi.');
          },
        });
      }
      break;
    }
    case 'ded-ok':
      host.approveDed(id);
      break;
    case 'ded-no':
      host.rejectDed(id);
      break;
    case 'ban-song':
      if (item) {
        openMenus.delete(id);
        host.banSong(id);
        snackbar(`Zabranjeno do kraja večeri: ${item.title}`);
      }
      break;
    case 'ban-artist':
      if (item) {
        openMenus.delete(id);
        const ok = await confirmBox('Zabraniti izvođača?', `„${item.artist}” do kraja večeri. Sve njegove pesme odlaze sa liste.`, 'Zabrani');
        if (ok) {
          const n = await host.banArtist(item.artist);
          snackbar(`Zabranjen izvođač: ${item.artist} (sklonjeno ${n})`);
        }
      }
      break;
    default:
      break;
  }
}

function wakeProblem(text) {
  $('#wake-status').textContent = text;
  $('#wake-chip').title = 'Isključi automatsko zaključavanje ekrana i drži uređaj na punjaču.';
  show($('#wake-chip'), true);
}

async function requestWakeLock() {
  if (!('wakeLock' in navigator) || !navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') {
    wakeProblem('Ekran može da se ugasi');
    return;
  }
  if (wakeLock || document.visibilityState !== 'visible') return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    show($('#wake-chip'), false);
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch (e) {
    wakeProblem('Ekran može da se ugasi');
  }
}

function startLive() {
  host.start().catch(() => {
    /* status „lib-error” prikazuje grešku */
  });
  requestWakeLock();
  scheduleRender();
}

function togglePause() {
  host.setPaused(!host.state.paused);
  snackbar(host.state.paused ? 'Predlozi su pauzirani. Glasanje radi.' : 'Predlozi su ponovo otvoreni.');
}

function wireControls() {
  const queue = $('#queue');
  queue.addEventListener('click', onQueueClick);
  // Ne renderuj listu dok DJ drži prst/miš na njoj (da klik ne promaši).
  const release = () => {
    pointerHeld = false;
  };
  queue.addEventListener('pointerdown', () => {
    pointerHeld = true;
    setTimeout(release, 1500);
  });
  queue.addEventListener('pointerup', release);
  queue.addEventListener('pointercancel', release);
  queue.addEventListener('pointerleave', release);

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#login-btn');
    btn.disabled = true;
    loginError('');
    const r = await sb.auth.signInWithPassword({ email: $('#login-email').value.trim(), password: $('#login-pass').value })
      .catch((err) => ({ error: err }));
    btn.disabled = false;
    if (r.error) {
      loginError(/invalid|credentials/i.test(r.error.message || '') ? 'Pogrešan mejl ili lozinka.' : 'Prijava nije uspela. Proveri internet i pokušaj ponovo.');
      return;
    }
    $('#login-pass').value = '';
    await loadHome();
  });

  $('#setup-org').addEventListener('change', fillLocations);
  $('#setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#setup-name').value.trim();
    if (!name) {
      $('#setup-name').focus();
      return;
    }
    const org = $('#setup-org').value;
    const loc = $('#setup-loc').value || null;
    const btn = $('#setup-btn');
    btn.disabled = true;
    setupError('');
    const { data, error } = await rpc(sb, 'dj_start', { p_org: org, p_location: loc, p_title: name });
    btn.disabled = false;
    if (error || !data) {
      setupError('Nema veze sa serverom. Pokušaj ponovo.');
      return;
    }
    if (!data.ok && data.code !== 'already_live') {
      setupError(data.msg || 'Nastup nije pokrenut.');
      return;
    }
    try {
      localStorage.setItem(LAST_START, JSON.stringify({ org, loc }));
    } catch (err) {
      /* nije bitno */
    }
    if (data.code === 'already_live') snackbar('Nastavljaš nastup koji je već u toku.');
    host.attach(data.session);
    requestWakeLock();
    scheduleRender();
  });

  $('#pass-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#new-pass');
    if (input.value.length < 8) {
      snackbar('Lozinka mora da ima najmanje 8 znakova.', { tone: 'tone-err' });
      return;
    }
    const r = await sb.auth.updateUser({ password: input.value }).catch((err) => ({ error: err }));
    input.value = '';
    snackbar(r.error ? 'Lozinka nije promenjena. Pokušaj ponovo.' : 'Lozinka je promenjena.', r.error ? { tone: 'tone-err' } : {});
  });

  $('#logout-btn').addEventListener('click', async () => {
    await sb.auth.signOut().catch(() => {});
    host.detach();
    await loadHome();
  });

  $('#pause-btn').addEventListener('click', togglePause);
  $('#resume-btn').addEventListener('click', togglePause);

  const sel = $('#max-per-hour');
  for (let i = L.LIMITS.MIN_PER_HOUR; i <= L.LIMITS.MAX_PER_HOUR; i++) sel.appendChild(h('option', { value: String(i) }, String(i)));
  sel.addEventListener('change', () => host.setMaxPerHour(Number(sel.value)));

  const range = $('#cooldown');
  range.addEventListener('input', () => {
    $('#cooldown-out').textContent = `${range.value} min`;
  });
  range.addEventListener('change', () => host.setCooldown(Number(range.value)));

  $('#ban-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#ban-input');
    const name = input.value.trim();
    if (!name) return;
    const n = await host.banArtist(name);
    input.value = '';
    snackbar(`Zabranjen izvođač: ${name}${n ? ` (sklonjeno ${n})` : ''}`);
  });
  $('#ban-list').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action="unban"]');
    if (btn) host.unban(Number(btn.dataset.index));
  });

  $('#copy-guest').addEventListener('click', async () => {
    const ok = await copyText(guestLink());
    snackbar(ok ? 'Link je kopiran.' : 'Kopiranje nije uspelo. Link je ispod QR koda.');
  });

  $('#end-btn').addEventListener('click', async () => {
    const ok = await confirmBox('Završiti nastup?',
      'Gosti i TV vide da ne nastupaš. Lista ostaje u istoriji nastupa.',
      'Završi nastup');
    if (!ok) return;
    if (demo) demo.stop();
    const ended = await host.end();
    if (ended === false) return;
    qrFor = '';
    seenIds.clear();
    queueRendered = false;
    if (DEMO) {
      show($('#demo-banner'), false);
      render($('#setup'),
        h('h1', null, 'Demo je gotov'),
        h('p', { class: 'muted' }, 'Gosti i TV sada vide da DJ ne nastupa.'),
        h('div', { class: 'row' },
          h('button', { class: 'btn btn-play', type: 'button', onclick: () => location.reload() }, icon('play', 'i-fill'), 'Pokreni ponovo'),
          h('a', { class: 'btn btn-ghost', href: './index.html' }, 'Početna')));
    } else {
      await loadHome();
    }
    snackbar('Nastup je završen.');
  });

  $('#net-retry').addEventListener('click', () => {
    if (host.netStatus === 'lib-error') location.reload();
    else host.retryNet();
  });

  $('#demo-toggle').addEventListener('click', () => {
    if (!demo) return;
    if (demo.running) demo.stop();
    else demo.resume();
    setButton($('#demo-toggle'), demo.running ? 'pause' : 'play', demo.running ? 'Zaustavi goste' : 'Pusti goste');
  });

  document.addEventListener('keydown', onShortcut);

  document.addEventListener('visibilitychange', () => {
    if (!host) return;
    if (document.visibilityState === 'visible') {
      unseen = 0;
      if (host.state) renderTitle(host.state);
    }
    if (document.visibilityState === 'visible' && host.active) {
      requestWakeLock();
      host.revive();
      scheduleRender();
    }
  });
  window.addEventListener('online', () => {
    if (host && host.active) host.revive();
    renderStatus();
  });
  window.addEventListener('offline', renderStatus);
}

// ---------------------------------------------------------------------------
// start
// ---------------------------------------------------------------------------

async function init() {
  fullscreenOnFirstTap();
  if (DEMO) {
    // Demo je ceo u ovom tabu (bez servera), pa sme da bude otvoren samo jednom.
    const lock = await acquireTabLock('djz-lock-demo');
    if (!lock.ok) {
      show($('#blocked'));
      $('#status-pill').className = 'status st-err';
      $('#status-text').textContent = 'Već otvoreno';
      $('#blocked-retry').addEventListener('click', () => location.reload());
      return;
    }
    host = new Host({ store, demo: true, onChange: scheduleRender, onStatus: renderStatus, onPeople: renderStatus });
    wireControls();
    host.setName('Demo · Klub Ponoć · DJ Marko');
    host.generateCodes(20);
    startLive();
    demo = startDemo(host, randInt);
    $('#demo-count').textContent = `${demo.count} simuliranih gostiju predlaže i glasa`;
    show($('#demo-banner'));
    renderStatus();
    renderAll();
    return;
  }
  try {
    sb = await getClient();
  } catch (e) {
    $('#status-pill').className = 'status st-err';
    $('#status-text').textContent = 'Biblioteka nije učitana';
    render($('#app'), h('section', { class: 'setup' },
      h('h1', null, 'Ne mogu da učitam aplikaciju'),
      h('p', { class: 'muted' }, libErrorText()),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => location.reload() }, 'Pokušaj ponovo')));
    return;
  }
  host = new CloudHost({
    sb,
    // Broj gostiju stiže u stanju sa servera, pa i statusna traka mora da se osveži (renderStatus zakazuje i render).
    onChange: renderStatus,
    onStatus: renderStatus,
    onError: (msg) => snackbar(msg, { tone: 'tone-err' }),
  });
  wireControls();
  sb.auth.onAuthStateChange((ev) => {
    if (ev === 'SIGNED_OUT') {
      signedIn = false;
      host.detach();
      renderStatus();
      renderAll();
    }
  });
  await loadHome();
}

init();
