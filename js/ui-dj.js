// js/ui-dj.js — DJ panel (host).
import { h, $, show, render, clear, snackbar, confirmBox, fmtTime, fmtDate, copyText, appBase } from './dom.js';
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
const openMenus = new Set();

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

function coverEl(md5, label, cls = 'cover') {
  const url = L.coverUrl(md5, 112);
  if (url) return h('img', { class: cls, src: url, alt: '', loading: 'lazy', width: 52, height: 52, referrerpolicy: 'no-referrer' });
  return h('span', { class: cls, 'aria-hidden': 'true' }, (label || '?').trim().charAt(0).toUpperCase() || '♪');
}

function guestLink() {
  return `${appBase()}g.html?id=${encodeURIComponent(host.peerId)}`;
}

// ---------------------------------------------------------------------------
// status veze
// ---------------------------------------------------------------------------

const STATUS = {
  idle: ['st-idle', 'Nastup nije počeo'],
  connecting: ['st-warn', 'Povezivanje…'],
  live: ['st-ok', 'Uživo ✓'],
  reconnecting: ['st-warn', 'Ponovno povezivanje…'],
  'id-busy': ['st-warn', 'Ponovno povezivanje…'],
  'id-taken': ['st-err', 'Nastup je otvoren negde drugde'],
  'server-down': ['st-err', 'Server nedostupan'],
  unsupported: ['st-err', 'WebRTC nije podržan'],
  error: ['st-err', 'Greška veze'],
  'lib-error': ['st-err', 'Biblioteka nije učitana'],
};

const PROBLEM = {
  'id-busy': 'Ponovno povezivanje… Prethodna veza se još oslobađa na serveru (do 60 s). Adresa se ne menja, odštampani QR kodovi i dalje važe.',
  'id-taken': 'Ovaj nastup je već otvoren na drugom uređaju ili pregledaču. Zatvori ga, pa klikni „Pokušaj ponovo”.',
  'server-down': 'Server za povezivanje trenutno nije dostupan. Pokušavam ponovo automatski…',
  reconnecting: 'Veza sa serverom je prekinuta, pokušavam ponovo. Gosti koji su već povezani i dalje mogu da šalju predloge.',
  unsupported: 'Ovaj pregledač ne podržava WebRTC. Koristi noviji Chrome, Safari ili Firefox.',
  error: 'Greška pri povezivanju. Klikni „Pokušaj ponovo”.',
  'lib-error': `Ne mogu da učitam biblioteku za povezivanje (PeerJS). ${libErrorText()}`,
};

function renderStatus() {
  if (!host) return;
  const s = host.active ? host.netStatus : 'idle';
  const [cls, text] = STATUS[s] || STATUS.idle;
  const pill = $('#status-pill');
  pill.className = `pill ${cls}`;
  let label = text;
  if (s === 'live' || s === 'reconnecting') {
    const p = host.people();
    label += ` · ${p.guests} ${plural(p.guests, 'gost', 'gosta', 'gostiju')}`;
    if (p.tv) label += ' · TV';
  }
  if (DEMO && host.active && demo) {
    // Simulirani gosti nisu na mreži, pa ih brojimo posebno.
    const p = host.people();
    pill.className = 'pill st-ok';
    label = `Demo ✓ · ${demo.count} simuliranih gostiju`;
    if (p.guests) label += ` + ${p.guests} ${plural(p.guests, 'pravi', 'prava', 'pravih')}`;
  }
  $('#status-text').textContent = label;

  const problem = host.active ? PROBLEM[s] : null;
  let msg = problem || '';
  if (msg && s === 'server-down' && navigator.onLine === false) msg = 'Nema interneta. Čim se veza vrati, nastavljam automatski.';
  if (DEMO && msg) msg = `Demo radi i bez interneta (simulirani gosti i TV u ovom pregledaču). Pravi telefoni: ${msg}`;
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

function renderAll() {
  const st = host.state;
  $('#top-name').textContent = st.name || 'DJ Želje';
  $('#top-sub').textContent = DEMO ? 'DJ panel · demo' : 'DJ panel';
  show($('#setup'), !st.active);
  show($('#live'), st.active);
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
  if (!np) {
    render(box, h('p', { class: 'muted' }, 'Još ništa. Kad klikneš „Pušteno”, pesma se pojavi ovde.'));
    return;
  }
  render(box,
    h('div', { class: 'song' },
      coverEl(np.cover, np.artist, 'cover cover-lg'),
      h('div', { class: 'song-text' },
        h('div', { class: 'song-title' }, np.title),
        h('div', { class: 'song-artist' }, np.artist),
        h('div', { class: 'small muted' }, `Pušteno u ${fmtTime(np.at)}`, np.boosted ? ' · ⚡ BOOST' : ''))));
}

function itemSignature(item) {
  const ded = item.ded ? `${item.ded.status}|${item.ded.text}` : '';
  return [item.id, L.voteCount(item), L.itemTables(item).join(','), item.boostAt, item.boostTable, ded, item.cover].join('#');
}

function buildItem(item) {
  const votes = L.voteCount(item);
  const tables = L.itemTables(item);
  const li = h('li', { class: `dj-item${item.boostAt ? ' is-boost' : ''}`, dataset: { id: item.id, sig: itemSignature(item) } });
  const head = h('div', { class: 'song' },
    h('span', { class: 'qpos' }, ''),
    coverEl(item.cover, item.artist),
    h('div', { class: 'song-text' },
      h('div', { class: 'song-title' }, item.title, item.boostAt ? ' ' : '', item.boostAt ? h('span', { class: 'badge badge-boost' }, '⚡ BOOST') : null),
      h('div', { class: 'song-artist' }, item.artist),
      h('div', { class: 'dj-meta' },
        h('span', { class: 'dj-votes' }, `👍 ${votes}`),
        tables.length ? h('span', null, `${tables.length === 1 ? 'Sto' : 'Stolovi'}: ${tables.join(', ')}`) : h('span', null, 'bez stola'),
        h('span', null, `predloženo ${fmtTime(item.at)}`))));
  li.appendChild(head);

  if (item.ded) {
    const who = item.ded.table ? ` (sto ${item.ded.table})` : '';
    const dedBox = h('div', { class: 'dj-ded' }, h('div', null, h('strong', null, `Posveta${who}: `), item.ded.text));
    if (item.ded.status === 'pending') {
      dedBox.appendChild(h('div', { class: 'row' },
        h('button', { class: 'btn btn-small btn-boost', type: 'button', dataset: { action: 'ded-ok', id: item.id } }, '✓ Odobri za TV'),
        h('button', { class: 'btn btn-small btn-ghost', type: 'button', dataset: { action: 'ded-no', id: item.id } }, 'Odbij posvetu')));
    } else {
      dedBox.appendChild(h('div', { class: 'small muted' }, item.ded.status === 'approved' ? '✓ Prikazano na TV-u' : 'Posveta odbijena'));
    }
    li.appendChild(dedBox);
  }

  const menu = h('details', { class: 'more', dataset: { menu: item.id } },
    h('summary', { 'aria-label': 'Još opcija' }, '⋯'),
    h('div', { class: 'more-menu' },
      h('button', { class: 'btn btn-small btn-ghost', type: 'button', dataset: { action: 'ban-song', id: item.id } }, '🚫 Zabrani ovu pesmu'),
      h('button', { class: 'btn btn-small btn-ghost', type: 'button', dataset: { action: 'ban-artist', id: item.id } }, '🚫 Zabrani izvođača')));
  if (openMenus.has(item.id)) menu.open = true;
  menu.addEventListener('toggle', () => {
    if (menu.open) openMenus.add(item.id);
    else openMenus.delete(item.id);
  });

  li.appendChild(h('div', { class: 'dj-actions' },
    h('button', { class: 'btn btn-play', type: 'button', dataset: { action: 'played', id: item.id }, 'aria-label': `Pušteno: ${item.title}` }, 'Pušteno ✓'),
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn btn-reject', type: 'button', dataset: { action: 'reject', id: item.id }, 'aria-label': `Odbij: ${item.title}` }, 'Odbij ✕'),
    menu));
  return li;
}

function renderQueue(st) {
  const ol = $('#queue');
  const sorted = L.sortQueue(st.queue);
  $('#queue-count').textContent = `(${sorted.length}/${L.LIMITS.MAX_QUEUE})`;
  show($('#paused-badge'), st.paused);
  if (!sorted.length) {
    for (const id of Array.from(openMenus)) openMenus.delete(id);
    render(ol, h('li', { class: 'empty' }, st.paused
      ? 'Predlozi su pauzirani. Gosti i dalje mogu da glasaju.'
      : 'Lista je prazna. Čim gosti skeniraju QR i predlože pesmu, pojaviće se ovde.'));
    return;
  }
  // Keyed: postojeći elementi se zadržavaju ako se pesma nije promenila (da se klik ne izgubi).
  const existing = {};
  for (const li of Array.from(ol.children)) if (li.dataset && li.dataset.id) existing[li.dataset.id] = li;
  const keep = new Set();
  sorted.forEach((item, idx) => {
    let li = existing[item.id];
    if (!li || li.dataset.sig !== itemSignature(item)) {
      const fresh = buildItem(item);
      if (li) ol.replaceChild(fresh, li);
      li = fresh;
    }
    li.querySelector('.qpos').textContent = String(idx + 1);
    keep.add(li);
    const at = ol.children[idx];
    if (at !== li) ol.insertBefore(li, at || null);
  });
  for (const li of Array.from(ol.children)) if (!keep.has(li)) ol.removeChild(li);
  for (const id of Array.from(openMenus)) if (!st.queue.some((x) => x.id === id)) openMenus.delete(id);
}

function renderControls(st) {
  $('#pause-btn').textContent = st.paused ? '▶ Nastavi primanje predloga' : '⏸ Pauziraj predloge';
  $('#pause-btn').className = `btn btn-block ${st.paused ? 'btn-boost' : 'btn-ghost'}`;
  const sel = $('#max-per-hour');
  if (document.activeElement !== sel) sel.value = String(st.settings.maxPerHour);
  const range = $('#cooldown');
  if (document.activeElement !== range) range.value = String(st.settings.cooldownMin);
  $('#cooldown-out').textContent = `${range.value} min`;
  const list = $('#ban-list');
  clear(list);
  st.banned.forEach((b, i) => {
    list.appendChild(h('li', null,
      h('span', null, b.type === 'artist' ? '🎤 ' : '🎵 ', b.label),
      h('button', { class: 'btn btn-small btn-ghost', type: 'button', dataset: { action: 'unban', index: String(i) } }, 'Ukloni')));
  });
}

function renderCodes() {
  const s = L.codeStats(host.codes);
  $('#codes-stats').textContent = s.total
    ? `Iskorišćeno: ${s.used} od ${s.total} (preostalo ${s.unused})`
    : 'Još nema kodova.';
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
    stat(s.guests, 'gostiju'),
    stat(s.proposals, 'predloga'),
    stat(s.boosts, 'boostova'),
    stat(s.played, 'puštenih pesama'),
    h('div', { class: 'stat', style: 'grid-column:1/-1' },
      h('div', { class: 'stat-num' }, s.topTable ? `🏆 Sto ${s.topTable.table}` : '—'),
      h('div', { class: 'stat-label' }, s.topTable ? `sto večeri · ${s.topTable.points} bodova` : 'sto večeri (još niko nema bodove)')));
}

function renderHistory(st) {
  const ol = $('#history');
  if (!st.history.length) {
    render(ol, h('li', { class: 'empty' }, 'Još nema puštenih pesama.'));
    return;
  }
  render(ol, st.history.slice(0, 100).map((x) =>
    h('li', { class: 'qrow' },
      h('span', { class: 'small muted nowrap' }, fmtTime(x.at)),
      h('div', { class: 'song-text' },
        h('div', { class: 'song-title' }, x.title),
        h('div', { class: 'song-artist' }, `${x.artist} · 👍 ${x.votes}`)))));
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
      () => render($('#guest-qr'), h('p', { class: 'small msg-err' }, 'QR kod nije učitan (proveri internet). Link ispod radi.')),
    );
  }
  if (DEMO) renderDemoPhone(link);
}

function renderDemoPhone(link) {
  const box = $('#demo-phone');
  if (host.netStatus !== 'live') {
    if (demoQrFor) {
      demoQrFor = '';
      render(box, 'Kad se demo poveže na internet, ovde će se pojaviti QR kod da probaš i sa pravim telefonom.');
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
        h('div', null,
          h('strong', null, 'Probaj sa pravim telefonom: '),
          'skeniraj kod (sto 7) ili otvori ',
          h('a', { href: phoneLink, target: '_blank', rel: 'noopener' }, 'stranicu za gosta'),
          ' u novom tabu.')));
  }, () => {
    render(box, h('a', { href: phoneLink, target: '_blank', rel: 'noopener' }, 'Otvori stranicu za gosta (sto 7)'));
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
}

// ---------------------------------------------------------------------------
// akcije
// ---------------------------------------------------------------------------

async function onQueueClick(e) {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const id = btn.dataset.id;
  const item = L.findItem(host.state, id);
  switch (btn.dataset.action) {
    case 'played':
      if (item) host.played(id);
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
        snackbar(`Zabranjena do kraja večeri: ${item.title}`);
      }
      break;
    case 'ban-artist':
      if (item) {
        openMenus.delete(id);
        const ok = await confirmBox('Zabraniti izvođača?', `„${item.artist}” do kraja večeri. Sve njegove pesme se sklanjaju sa liste.`, 'Zabrani');
        if (ok) {
          const n = host.banArtist(item.artist);
          snackbar(`Zabranjen izvođač: ${item.artist} (uklonjeno ${n})`);
        }
      }
      break;
    default:
      break;
  }
}

async function requestWakeLock() {
  const status = $('#wake-status');
  if (!('wakeLock' in navigator) || !navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') {
    status.textContent = ' Ovaj pregledač ne može sam da drži ekran upaljen — isključi automatsko zaključavanje ekrana.';
    return;
  }
  if (wakeLock || document.visibilityState !== 'visible') return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    status.textContent = ' Ekran se neće sam ugasiti dok je ovaj tab otvoren.';
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch (e) {
    status.textContent = ' Ekran može da se ugasi — isključi automatsko zaključavanje ekrana.';
  }
}

function startLive() {
  host.start().catch(() => {
    /* status „lib-error” prikazuje grešku */
  });
  requestWakeLock();
  scheduleRender();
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

  $('#pause-btn').addEventListener('click', () => {
    host.setPaused(!host.state.paused);
    snackbar(host.state.paused ? 'Predlozi su pauzirani. Glasanje i dalje radi.' : 'Predlozi su ponovo otvoreni.');
  });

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
    snackbar(`Zabranjen izvođač: ${name}${n ? ` (uklonjeno ${n})` : ''}`);
  });
  $('#ban-list').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action="unban"]');
    if (btn) host.unban(Number(btn.dataset.index));
  });

  $('#gen-codes').addEventListener('click', () => {
    host.generateCodes(20);
    snackbar('Napravljeno je 20 novih kodova. Klikni „Štampaj kodove”.');
  });
  $('#clear-codes').addEventListener('click', async () => {
    const ok = await confirmBox('Obrisati sve kodove?', 'Odštampani kodovi više neće raditi. Ovo ne može da se poništi.', 'Obriši sve');
    if (ok) host.clearCodes();
  });

  $('#copy-guest').addEventListener('click', async () => {
    const ok = await copyText(guestLink());
    snackbar(ok ? 'Link je kopiran.' : 'Kopiranje nije uspelo — označi link i kopiraj ručno.');
  });

  $('#end-btn').addEventListener('click', async () => {
    const ok = await confirmBox('Kraj nastupa?',
      'Gosti će videti poruku „DJ trenutno ne nastupa”. Lista se arhivira. Boost kodovi ostaju za sledeći put.',
      'Završi nastup');
    if (!ok) return;
    if (demo) demo.stop();
    await host.end();
    qrFor = '';
    if (DEMO) {
      render($('#setup'),
        h('h1', null, 'Demo je završen'),
        h('p', { class: 'muted' }, 'Gosti i TV sada vide poruku „DJ trenutno ne nastupa”.'),
        h('div', { class: 'row' },
          h('button', { class: 'btn btn-play', type: 'button', onclick: () => location.reload() }, '▶ Pokreni demo ponovo'),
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
    $('#demo-toggle').textContent = demo.running ? '⏸ Zaustavi simulaciju' : '▶ Nastavi simulaciju';
  });

  document.addEventListener('visibilitychange', () => {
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
    $('#status-pill').className = 'pill st-err';
    $('#status-text').textContent = 'Već otvoreno';
    $('#blocked-retry').addEventListener('click', () => location.reload());
    return;
  }
  host = new Host({ store, demo: DEMO, onChange: scheduleRender, onStatus: renderStatus, onPeople: renderStatus });
  wireControls();

  if (DEMO) {
    document.title = 'Demo · DJ panel · DJ Želje';
    host.setName('Demo · Klub Ponoć · DJ Marko');
    host.generateCodes(20);
    startLive();
    demo = startDemo(host, randInt);
    $('#demo-count').textContent = `${demo.count} simuliranih gostiju`;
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
