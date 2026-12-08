// js/ui-landing.js — stalni QR: /a/<organizacija>[/<lokacija>][?sto=N]
//  * 0 nastupa uživo: „Nastup nije u toku” (uz sledeći zakazani), stranica čeka i sama ulazi;
//  * 1 nastup: ulazi odmah;
//  * više nastupa: lista, a izbor se pamti za to veče.
import { h, $, show, render, icon, fmtTime, fmtDate } from './dom.js';
import { connectCloud, rpc } from './net.js';
import { libErrorText } from './loader.js';
import { fullscreenOnFirstTap } from './fullscreen.js';

const SLUG = '[a-z0-9]+(?:-[a-z0-9]+)*';
const PATH_RE = new RegExp(`^/a/(${SLUG})(?:/(${SLUG}))?/?$`);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const POLL_MS = 30000;

const params = new URLSearchParams(location.search);
const forcePick = params.get('izbor') === '1';
const table = (() => {
  const n = parseInt(params.get('sto') || '', 10);
  return Number.isFinite(n) && n >= 1 && n <= 999 ? n : 0;
})();

let orgSlug = '';
let locSlug = '';
let sb = null;
let channel = null;
let pollTimer = 0;
let loading = false;
let leaving = false;

function lower(s) {
  return String(s || '').toLowerCase();
}

/** „Veče” kao na serveru: beogradsko vreme pomereno 6 h unazad (nastup od 23 do 03 h je jedno veče). */
function eveningKey(now = Date.now()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Belgrade', year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date(now - 6 * 3600 * 1000));
  } catch (e) {
    return new Date(now - 6 * 3600 * 1000).toISOString().slice(0, 10);
  }
}

function pickKey() {
  return `djz_pick:${orgSlug}${locSlug ? `/${locSlug}` : ''}`;
}

function rememberedPick() {
  try {
    const v = JSON.parse(localStorage.getItem(pickKey()) || 'null');
    return v && v.ev === eveningKey() && UUID_RE.test(v.sid) ? v.sid : '';
  } catch (e) {
    return '';
  }
}

function rememberPick(sid) {
  try {
    localStorage.setItem(pickKey(), JSON.stringify({ sid, ev: eveningKey() }));
  } catch (e) {
    /* bez pamćenja: lista se prikaže ponovo */
  }
}

function setNotice(name, title, text, spinning = false) {
  const box = $('#notice-icon');
  render(box, icon(name));
  box.classList.toggle('is-spinning', spinning);
  $('#notice-title').textContent = title;
  $('#notice-text').textContent = text || '';
  show($('#notice'), true);
  show($('#pick'), false);
}

function backPath() {
  return `/a/${orgSlug}${locSlug ? `/${locSlug}` : ''}`;
}

function enter(sid) {
  if (leaving) return;
  leaving = true;
  stopWatching();
  const q = new URLSearchParams({ s: sid, a: backPath() });
  if (table) q.set('sto', String(table));
  location.replace(`/g.html?${q.toString()}`);
}

function nextText(next) {
  if (!next || typeof next.at !== 'number') return '';
  const when = `${fmtDate(next.at)} u ${fmtTime(next.at)}`;
  const parts = [next.title, when, next.location].filter((x) => typeof x === 'string' && x);
  return `Sledeći nastup: ${parts.join(' · ')}`;
}

function renderPick(live) {
  const list = $('#pick-list');
  render(list, ...live.map((s) => {
    const meta = [s.location && s.location.name, s.dj, typeof s.startedAt === 'number' ? `od ${fmtTime(s.startedAt)}` : '']
      .filter((x) => typeof x === 'string' && x);
    return h('li', null,
      h('button', {
        class: 'landing-item', type: 'button',
        onclick: () => {
          rememberPick(s.id);
          enter(s.id);
        },
      },
      h('span', { class: 'landing-item-title' }, s.title || 'Nastup'),
      h('span', { class: 'landing-item-meta' }, meta.join(' · ')),
      icon('play', 'i-fill landing-item-go')));
  }));
  show($('#notice'), false);
  show($('#pick'), true);
}

function applyLanding(d) {
  const org = d.org;
  document.title = `${org.name} · DJ Želje`;
  $('#org-name').textContent = org.name;
  $('#loc-name').textContent = d.location ? d.location.name : (table ? `Sto ${table}` : '');
  show($('#next'), false);

  if (org.status !== 'active') {
    setNotice('pause', 'Trenutno nedostupno', 'Predlozi pesama trenutno ne rade. Probaj kasnije.');
    return;
  }

  const live = Array.isArray(d.live) ? d.live.filter((s) => s && UUID_RE.test(s.id)) : [];
  if (live.length === 1 && !forcePick) {
    enter(live[0].id);
    return;
  }
  if (live.length > 1 || (live.length === 1 && forcePick)) {
    const remembered = forcePick ? '' : rememberedPick();
    if (remembered && live.some((s) => s.id === remembered)) {
      enter(remembered);
      return;
    }
    renderPick(live);
    return;
  }

  setNotice('record', 'Nastup nije u toku', 'Stranica se sama uključuje kad krene svirka. Možeš da je ostaviš otvorenu.');
  const nt = nextText(d.next);
  $('#next').textContent = nt;
  show($('#next'), !!nt);
}

async function load() {
  if (loading || leaving || !sb) return;
  loading = true;
  try {
    const { data, error } = await rpc(sb, 'org_landing', { p_org: orgSlug, p_loc: locSlug || null });
    if (error || !data) {
      setNotice('wifi-off', 'Server ne odgovara', 'Pokušavam ponovo…', true);
      return;
    }
    if (!data.ok) {
      stopWatching();
      setNotice('qr', 'Adresa ne postoji', data.msg === 'Ova adresa ne postoji.' ? 'Proveri link ili ponovo skeniraj QR kod.' : 'Ponovo skeniraj QR kod.');
      return;
    }
    if (data.redirect && typeof data.org.slug === 'string') {
      orgSlug = data.org.slug;
      history.replaceState(null, '', `${backPath()}${location.search}`);
    }
    if (data.locationMissing) {
      // Lokacija više ne postoji: prikaži celu organizaciju.
      locSlug = '';
      history.replaceState(null, '', `${backPath()}${location.search}`);
    }
    watchOrg(data.org.id);
    applyLanding(data);
  } finally {
    loading = false;
  }
}

function watchOrg(orgId) {
  if (channel || !UUID_RE.test(orgId)) return;
  channel = sb.channel(`o:${orgId}`, { config: { private: true } });
  channel.on('broadcast', { event: 'sessions' }, () => load());
  channel.subscribe();
}

function stopWatching() {
  clearInterval(pollTimer);
  pollTimer = 0;
  if (channel && sb) {
    sb.removeChannel(channel);
    channel = null;
  }
}

async function init() {
  fullscreenOnFirstTap();
  const m = PATH_RE.exec(lower(location.pathname));
  if (!m || m[1].length > 40 || (m[2] && m[2].length > 40)) {
    setNotice('qr', 'Link nije ispravan', 'Ponovo skeniraj QR kod.');
    return;
  }
  orgSlug = m[1];
  locSlug = m[2] || '';

  try {
    ({ sb } = await connectCloud());
  } catch (e) {
    setNotice('wifi-off', e.kind === 'lib' ? 'Nema veze' : 'Server ne odgovara', e.kind === 'lib' ? libErrorText() : 'Probaj ponovo za par sekundi.');
    const btn = $('#retry');
    btn.onclick = () => location.reload();
    show(btn, true);
    return;
  }
  await load();
  pollTimer = setInterval(load, POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') load();
  });
}

init();
