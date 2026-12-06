// js/ui-dj.js — DJ panel (host).
import { h, $, show, render, clear, snackbar, confirmBox, fmtTime, fmtDate, copyText, appBase, icon } from './dom.js';
import { createStore, randInt } from './storage.js';
import { acquireTabLock } from './tablock.js';
import { Host } from './host.js';
import { startDemo } from './demo.js';
import { loadQr, qrSvg } from './qr.js';
import { libErrorText } from './loader.js';
import * as L from './logic.js';

const params = new URLSearchParams(location.search);
const DEMO = params.get('demo') === '1';

const store = createStore({ memoryOnly: DEMO, onProblem: () => show($('#storage-warning')) });

let host = null;
let demo = null;
let wakeLock = null;
let renderQueued = false;
let pointerHeld = false;
let qrFor = '';
let demoQrFor = '';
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

function guestLink() {
  return `${appBase()}g.html?id=${encodeURIComponent(host.peerId)}`;
}

function setButton(btn, iconName, text) {
  render(btn, icon(iconName), h('span', null, text));
}

// ---------------------------------------------------------------------------
// status veze
// ---------------------------------------------------------------------------

const STATUS = {
  idle: ['st-idle', 'Nastup nije počeo'],
  connecting: ['st-warn', 'Povezivanje…'],
  live: ['st-ok', 'Uživo'],
  reconnecting: ['st-warn', 'Ponovno povezivanje…'],
  'id-busy': ['st-warn', 'Ponovno povezivanje…'],
  'id-taken': ['st-err', 'Nastup je otvoren negde drugde'],
  'server-down': ['st-err', 'Server nedostupan'],
  unsupported: ['st-err', 'WebRTC nije podržan'],
  error: ['st-err', 'Greška veze'],
  'lib-error': ['st-err', 'Biblioteka nije učitana'],
};

const PROBLEM = {
  'id-busy': 'Ponovo se povezujem. Server oslobađa prethodnu vezu, to traje do 60 s. Odštampani QR kodovi i dalje važe.',
  'id-taken': 'Ovaj nastup je otvoren na drugom uređaju ili pregledaču. Zatvori ga, pa pokušaj ponovo.',
  'server-down': 'Server za povezivanje nije dostupan. Pokušavam ponovo automatski.',
  reconnecting: 'Veza sa serverom je prekinuta. Gosti koji su već povezani i dalje šalju predloge.',
  unsupported: 'Ovaj pregledač ne podržava WebRTC. Koristi noviji Chrome, Safari ili Firefox.',
  error: 'Greška pri povezivanju.',
  'lib-error': `Ne mogu da učitam biblioteku za povezivanje. ${libErrorText()}`,
};

function renderStatus() {
  if (!host) return;
  const s = host.active ? host.netStatus : 'idle';
  const [cls, text] = STATUS[s] || STATUS.idle;
  const pill = $('#status-pill');
  pill.className = `status ${cls}`;
  let label = text;
  if (s === 'live' || s === 'reconnecting') {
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
  show($('#net-retry'), s === 'id-taken' || s === 'error' || s === 'lib-error');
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
  renderTitle(st);
  $('#top-name').textContent = st.name || 'DJ Želje';
  $('#top-sub').textContent = DEMO ? 'DJ panel · demo' : 'DJ panel';
  show($('#setup'), !st.active);
  show($('#live'), st.active);
  show($('#tools'), st.active);
  if (!st.active) {
    renderArchive();
    return;
  }
  renderNow(st);
  renderQueue(st);
  renderControls(st);
  renderCodes();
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

function renderCodes() {
  const s = L.codeStats(host.codes);
  if (s.total) {
    render($('#codes-stats'), h('strong', null, String(s.unused)), `${plural(s.unused, 'slobodan', 'slobodna', 'slobodnih')} od ${s.total}`);
  } else {
    render($('#codes-stats'), 'Još nema kodova.');
  }
  const list = $('#codes-list');
  clear(list);
  const codes = Object.keys(host.codes.codes).sort((a, b) => host.codes.codes[b].c - host.codes.codes[a].c || (a < b ? -1 : 1));
  for (const c of codes) {
    const used = !!host.codes.codes[c].u;
    list.appendChild(h('span', { class: used ? 'used' : '', title: used ? 'Iskorišćen' : 'Slobodan' }, L.formatCode(c)));
  }
  show($('#clear-codes'), codes.length > 0);
  $('#print-codes').setAttribute('aria-disabled', s.unused ? 'false' : 'true');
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
  if (!host.peerId) return;
  const link = guestLink();
  $('#guest-link').textContent = link;
  $('#open-tv').href = DEMO ? './tv.html?demo=1' : `./tv.html?id=${encodeURIComponent(host.peerId)}`;
  $('#open-qr').href = `./qr.html?id=${encodeURIComponent(host.peerId)}&ime=${encodeURIComponent(host.state.name || '')}`;
  if (qrFor !== link) {
    qrFor = link;
    loadQr().then(
      () => render($('#guest-qr'), qrSvg(link, { label: 'QR kod za goste' })),
      () => render($('#guest-qr'), h('p', { class: 'small msg-err' }, 'QR kod nije učitan. Link radi.')),
    );
  }
  if (DEMO) renderDemoPhone(link);
}

function renderDemoPhone(link) {
  const box = $('#demo-phone');
  if (host.netStatus !== 'live') {
    if (demoQrFor) {
      demoQrFor = '';
      render(box);
    }
    return;
  }
  const phoneLink = `${link}&sto=7`;
  if (demoQrFor === phoneLink) return;
  demoQrFor = phoneLink;
  loadQr().then(() => {
    render(box,
      h('div', { class: 'qr-box' },
        qrSvg(phoneLink, { label: 'QR kod za probu sa telefonom' }),
        h('div', { class: 'small' },
          h('strong', null, 'Probaj telefonom'),
          h('br'),
          h('span', { class: 'muted' }, 'sto 7 · '),
          h('a', { href: phoneLink, target: '_blank', rel: 'noopener' }, 'otvori kao gost'))));
  }, () => {
    render(box, h('a', { href: phoneLink, target: '_blank', rel: 'noopener' }, 'Otvori kao gost (sto 7)'));
  });
}

function renderArchive() {
  const box = $('#archive-box');
  const list = $('#archive-list');
  const arch = host.archive || [];
  show(box, arch.length > 0);
  render(list, arch.map((a) =>
    h('li', { class: 'qrow' },
      h('div', { class: 'song-text' },
        h('div', { class: 'song-title' }, `${fmtDate(a.endedAt)} · ${a.name || 'Nastup'}`),
        h('div', { class: 'song-artist' },
          `${a.stats.played} puštenih · ${a.stats.proposals} predloga · ${a.stats.boosts} boostova · ${a.stats.guests} gostiju`,
          a.stats.topTable ? ` · sto večeri: ${a.stats.topTable.table}` : '')))));
  const input = $('#setup-name');
  if (document.activeElement !== input && !input.value) input.value = host.state.name || '';
  updateNameWarn();
}

/** Upozorenje samo kad novo ime menja adresu nastupa (a stara je već postojala). */
function updateNameWarn() {
  const old = host && host.state.name ? L.slugify(host.state.name) : '';
  const now = L.slugify($('#setup-name').value.trim());
  show($('#name-warn'), !DEMO && !!old && !!now && old !== now);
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
    onAction: () => {
      if (host.undoPlayed(snap)) snackbar('Vraćeno na listu.');
      else snackbar('Ne može da se vrati, posle nje je puštena druga pesma.', { tone: 'tone-err' });
    },
  });
}

/** Prečice za laptop: Enter = Pušteno za prvu pesmu, P = pauza predloga. */
function onShortcut(e) {
  if (!host || !host.state.active || e.defaultPrevented || e.repeat) return;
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
          onAction: () => {
            host.undoReject(snap);
            snackbar('Vraćeno na listu.');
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
          const n = host.banArtist(item.artist);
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

  $('#setup-name').addEventListener('input', updateNameWarn);
  $('#setup-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('#setup-name').value.trim();
    if (!name) {
      $('#setup-name').focus();
      return;
    }
    host.setName(name);
    startLive();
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

  $('#ban-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#ban-input');
    const name = input.value.trim();
    if (!name) return;
    const n = host.banArtist(name);
    input.value = '';
    snackbar(`Zabranjen izvođač: ${name}${n ? ` (sklonjeno ${n})` : ''}`);
  });
  $('#ban-list').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action="unban"]');
    if (btn) host.unban(Number(btn.dataset.index));
  });

  $('#gen-codes').addEventListener('click', () => {
    host.generateCodes(20);
    snackbar('20 novih kodova. Odštampaj ih za šank.');
  });
  $('#clear-codes').addEventListener('click', async () => {
    const ok = await confirmBox('Obrisati sve kodove?', 'Odštampani kodovi prestaju da rade. Ovo ne može da se vrati.', 'Obriši sve');
    if (ok) host.clearCodes();
  });

  $('#copy-guest').addEventListener('click', async () => {
    const ok = await copyText(guestLink());
    snackbar(ok ? 'Link je kopiran.' : 'Kopiranje nije uspelo. Link je ispod QR koda.');
  });

  $('#end-btn').addEventListener('click', async () => {
    const ok = await confirmBox('Završiti nastup?',
      'Gosti i TV vide da ne nastupaš. Lista ide u arhivu, boost kodovi ostaju.',
      'Završi nastup');
    if (!ok) return;
    if (demo) demo.stop();
    await host.end();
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
    if (host.active) host.revive();
    renderStatus();
  });
  window.addEventListener('offline', renderStatus);
}

// ---------------------------------------------------------------------------
// start
// ---------------------------------------------------------------------------

async function init() {
  const lock = await acquireTabLock(DEMO ? 'djz-lock-demo' : 'djz-lock-dj');
  if (!lock.ok) {
    show($('#blocked'));
    $('#status-pill').className = 'status st-err';
    $('#status-text').textContent = 'Već otvoreno';
    $('#blocked-retry').addEventListener('click', () => location.reload());
    return;
  }
  host = new Host({ store, demo: DEMO, onChange: scheduleRender, onStatus: renderStatus, onPeople: renderStatus });
  wireControls();

  if (DEMO) {
    host.setName('Demo · Klub Ponoć · DJ Marko');
    host.generateCodes(20);
    startLive();
    demo = startDemo(host, randInt);
    $('#demo-count').textContent = `${demo.count} simuliranih gostiju predlaže i glasa`;
    show($('#demo-banner'));
    // Demo kodovi žive samo u memoriji ovog taba; vide se u „Svi kodovi”.
    show($('#print-codes'), false);
  } else if (host.active) {
    // Osvežavanje ili restart browsera: nastavi isti nastup sa istim ID-jem.
    startLive();
  }
  renderStatus();
  renderAll();
}

init();
