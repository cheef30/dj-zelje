// js/ui-admin.js — super admin (/admin). Nigde nije linkovan; bez super admin naloga RPC-ovi vraćaju grešku.
// Sve izmene idu kroz admin_* RPC funkcije (svaka upisuje audit), a DJ nalozi kroz Edge Function „admin-users”.
import { h, $, $all, show, render, icon, snackbar, confirmBox, copyText } from './dom.js';
import { getClient, currentSession, rpc } from './net.js';
import { SUPABASE } from './config.js';
import { libErrorText, showFatal } from './loader.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const LIVE_EVERY = 10000;
const PAGE = 50;

// Link za novu lozinku (iz mejla) nosi „type=recovery” u hešu; to se proverava pre nego što ga biblioteka obriše.
const RECOVERY = /(^|[#&])type=recovery(&|$)/.test(location.hash);
const HASH_ERROR = (() => {
  const m = /(?:^|[#&])error_description=([^&]*)/.exec(location.hash);
  return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : '';
})();

let sb = null;
let me = null;
let liveTimer = 0;
let orgsCache = null;
let djsCache = null;
const sessFilter = { org: '', status: '', from: '', to: '', offset: 0 };
let auditOffset = 0;
let couponOrg = '';

// ---------------------------------------------------------------------------
// Pomoćnici
// ---------------------------------------------------------------------------

function pad(n) {
  return String(n).padStart(2, '0');
}

function fmtDT(ms) {
  if (typeof ms !== 'number') return '—';
  const d = new Date(ms);
  return `${d.getDate()}.${d.getMonth() + 1}. ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtDur(ms) {
  if (typeof ms !== 'number' || ms < 0) return '';
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${pad(m % 60)} min`;
}

function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/đ/g, 'dj')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

const STATUS_LABEL = { live: 'uživo', ended: 'završen', scheduled: 'zakazan', active: 'aktivna', paused: 'pauzirana', archived: 'arhivirana' };
const END_LABEL = { dj: 'DJ', auto: 'automatski', admin: 'administrator' };
const ROLE_LABEL = { dj: 'DJ', org_admin: 'admin organizacije' };
const COUPON_LABEL = { unused: 'neprodat', sold: 'prodat', redeemed: 'iskorišćen', void: 'poništen', expired: 'istekao' };

function errMsg(error) {
  if (!error) return 'Greška.';
  if (error.code === '42501') return 'Nemaš pravo na ovu akciju.';
  return 'Server ne odgovara. Probaj ponovo.';
}

/** RPC sa porukom o grešci. Vraća podatke ili null. */
async function api(fn, args) {
  const { data, error } = await rpc(sb, fn, args);
  if (error) {
    if (error.code === '42501') denied();
    else snackbar(errMsg(error), { tone: 'tone-err' });
    return null;
  }
  return data;
}

/** Rezultat {ok,msg} → poruka. Vraća true ako je uspelo. */
function done(res, okText) {
  if (!res) return false;
  if (res.ok === false) {
    snackbar(res.msg || 'Nije uspelo.', { tone: 'tone-err' });
    return false;
  }
  if (okText) snackbar(okText);
  return true;
}

async function callUsers(body) {
  const session = await currentSession(sb);
  if (!session) return { ok: false, msg: 'Prijavi se ponovo.' };
  try {
    const r = await fetch(`${SUPABASE.url}/functions/v1/admin-users`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.access_token}`, apikey: SUPABASE.key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await r.json().catch(() => null);
    return data && typeof data === 'object' ? data : { ok: false, msg: 'Server ne odgovara.' };
  } catch (e) {
    return { ok: false, msg: 'Server ne odgovara.' };
  }
}

function field(label, input, hint) {
  const id = input.id || `f-${Math.random().toString(36).slice(2, 9)}`;
  input.id = id;
  return h('div', { class: 'field' }, h('label', { for: id }, label), input, hint ? h('p', { class: 'hint' }, hint) : null);
}

function select(options, value) {
  const s = h('select', null, ...options.map(([v, t]) => h('option', { value: v, selected: v === value }, t)));
  s.value = value;
  return s;
}

function card(...children) {
  return h('section', { class: 'admin-card' }, ...children);
}

function kv(label, value) {
  return h('div', { class: 'admin-kv' }, h('span', { class: 'admin-kv-label' }, label), h('span', { class: 'admin-kv-value' }, value));
}

function stat(num, label) {
  return h('div', { class: 'stat' }, h('div', { class: 'stat-num' }, String(num)), h('div', { class: 'stat-label' }, label));
}

function busy(btn, on) {
  if (btn) btn.disabled = on;
}

/** Lozinka (ili kod) prikazan samo jednom, sa kopiranjem. */
function secretBox(title, text, secret) {
  return h('div', { class: 'banner banner-info admin-secret', role: 'status' },
    h('strong', null, title),
    h('code', { class: 'admin-code' }, secret),
    h('button', {
      class: 'btn btn-ghost btn-small', type: 'button',
      onclick: async () => snackbar((await copyText(secret)) ? 'Kopirano.' : 'Kopiranje nije uspelo.'),
    }, 'Kopiraj'),
    h('span', { class: 'hint' }, text));
}

// ---------------------------------------------------------------------------
// Prijava
// ---------------------------------------------------------------------------

function screen(name) {
  for (const id of ['loading', 'login', 'setpass', 'denied', 'admin']) show($(`#${id}`), id === name);
  show($('#logout-btn'), name === 'admin' || name === 'denied' || name === 'setpass');
}

function denied() {
  stopLive();
  screen('denied');
}

async function enter() {
  const session = await currentSession(sb);
  if (!session || !session.user || session.user.is_anonymous) {
    me = null;
    screen('login');
    return;
  }
  me = session.user;
  if (RECOVERY && !enter.recovered) {
    $('#setpass-user').value = me.email || '';
    screen('setpass');
    return;
  }
  const { data, error } = await rpc(sb, 'is_super_admin');
  if (error) {
    screen('login');
    $('#login-error').textContent = 'Server ne odgovara. Probaj ponovo.';
    return;
  }
  if (data !== true) {
    denied();
    return;
  }
  $('#who').textContent = me.email || 'Administracija';
  screen('admin');
  route();
}

function bindAuth() {
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#login-btn');
    const err = $('#login-error');
    err.textContent = '';
    busy(btn, true);
    const r = await sb.auth.signInWithPassword({ email: $('#login-email').value.trim(), password: $('#login-pass').value })
      .catch((x) => ({ error: x }));
    busy(btn, false);
    if (r.error) {
      err.textContent = /invalid/i.test(r.error.message || '') ? 'Pogrešan mejl ili lozinka.' : 'Prijava nije uspela. Probaj ponovo.';
      return;
    }
    $('#login-pass').value = '';
    enter();
  });

  $('#forgot-btn').addEventListener('click', async () => {
    const email = $('#login-email').value.trim();
    const err = $('#login-error');
    if (!email) {
      err.textContent = 'Upiši mejl, pa klikni ponovo.';
      $('#login-email').focus();
      return;
    }
    const r = await sb.auth.resetPasswordForEmail(email, { redirectTo: `${location.origin}/admin` }).catch((x) => ({ error: x }));
    err.textContent = r.error
      ? 'Slanje nije uspelo (najviše 2 mejla na sat). Probaj kasnije.'
      : 'Ako nalog postoji, stiže mejl sa linkom za novu lozinku.';
  });

  $('#setpass-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pass = $('#setpass-pass').value;
    const err = $('#setpass-error');
    if (pass.length < 10) {
      err.textContent = 'Lozinka mora da ima bar 10 znakova.';
      return;
    }
    busy($('#setpass-btn'), true);
    const r = await sb.auth.updateUser({ password: pass }).catch((x) => ({ error: x }));
    busy($('#setpass-btn'), false);
    if (r.error) {
      err.textContent = /different|same/i.test(r.error.message || '') ? 'Izaberi lozinku koju ranije nisi koristio.' : 'Lozinka nije sačuvana. Probaj ponovo.';
      return;
    }
    $('#setpass-pass').value = '';
    enter.recovered = true;
    snackbar('Lozinka je sačuvana.');
    enter();
  });

  $('#logout-btn').addEventListener('click', async () => {
    stopLive();
    await sb.auth.signOut().catch(() => {});
    location.replace('/admin');
  });
}

// ---------------------------------------------------------------------------
// Navigacija (#uzivo, #nastupi, #nastup/<id>, #organizacije, #djevi, #kuponi, #audit)
// ---------------------------------------------------------------------------

function route() {
  if (!me || $('#admin').hidden) return;
  const hash = location.hash.replace(/^#/, '');
  const [tab, arg] = hash.split('/');
  stopLive();
  const active = tab === 'nastup' ? 'nastupi' : (tab || 'uzivo');
  for (const a of $all('#tabs a')) {
    if (a.dataset.tab === active) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  const view = $('#view');
  render(view, h('p', { class: 'muted admin-loading' }, 'Učitavanje…'));
  if (tab === 'nastup' && UUID_RE.test(arg || '')) viewSession(arg);
  else if (tab === 'nastupi') viewSessions();
  else if (tab === 'organizacije') viewOrgs();
  else if (tab === 'djevi') viewDjs();
  else if (tab === 'kuponi') viewCoupons();
  else if (tab === 'audit') viewAudit();
  else viewLive();
}

function currentTab() {
  const tab = location.hash.replace(/^#/, '').split('/')[0];
  return tab || 'uzivo';
}

function stopLive() {
  clearTimeout(liveTimer);
  liveTimer = 0;
}

async function loadOrgs(force = false) {
  if (!orgsCache || force) orgsCache = (await api('admin_orgs')) || orgsCache || [];
  return orgsCache;
}

async function loadDjs(force = false) {
  if (!djsCache || force) djsCache = (await api('admin_djs')) || djsCache || [];
  return djsCache;
}

// ---------------------------------------------------------------------------
// Uživo
// ---------------------------------------------------------------------------

function sessionTitle(s) {
  return [s.org && s.org.name, s.location && s.location.name].filter(Boolean).join(' · ');
}

async function sessionAction(s, action, paused) {
  if (action === 'end') {
    const ok = await confirmBox('Završiti nastup?', `„${s.title}” (${s.dj ? s.dj.name : 'DJ'}). Gosti vide poruku o kraju.`, 'Završi nastup');
    if (!ok) return false;
  }
  const res = await api('admin_session_action', { p_session: s.id, p_action: action, p_paused: paused == null ? null : paused });
  return done(res, action === 'end' ? 'Nastup je završen.' : (paused ? 'Predlozi su pauzirani.' : 'Predlozi rade.'));
}

function liveCard(s, refresh) {
  const np = s.np ? `${s.np.a} — ${s.np.t}` : '—';
  const next = s.next ? `${s.next.a} — ${s.next.t}` : '—';
  return card(
    h('div', { class: 'admin-card-head' },
      h('div', null,
        h('p', { class: 'admin-eyebrow' }, sessionTitle(s)),
        h('h2', null, h('a', { href: `#nastup/${s.id}` }, s.title))),
      s.paused ? h('span', { class: 'badge' }, 'pauza') : null),
    h('p', { class: 'muted' }, `${s.dj ? s.dj.name : 'DJ'} · od ${fmtDT(s.startedAt)} · poslednja aktivnost ${fmtDT(s.lastActivity)}`),
    h('div', { class: 'stats admin-stats' },
      stat(s.guestsNow, 'gostiju sada'),
      stat(s.tvNow, 'TV'),
      stat(s.proposals, 'predloga'),
      stat(s.played, 'pušteno'),
      stat(s.boosts, 'boost'),
      stat(s.queued, 'na listi')),
    kv('Sada svira', np),
    kv('Sledeća', next),
    h('div', { class: 'row admin-actions' },
      h('a', { class: 'btn btn-ghost btn-small', href: `#nastup/${s.id}` }, 'Detalj'),
      h('button', {
        class: 'btn btn-ghost btn-small', type: 'button',
        onclick: async () => { if (await sessionAction(s, 'pause', !s.paused)) refresh(); },
      }, s.paused ? 'Nastavi predloge' : 'Pauziraj predloge'),
      h('button', {
        class: 'btn btn-danger btn-small', type: 'button',
        onclick: async () => { if (await sessionAction(s, 'end')) refresh(); },
      }, 'Završi nastup')));
}

async function viewLive() {
  const view = $('#view');
  const tick = async () => {
    stopLive();
    const data = await api('admin_live');
    if (!data || currentTab() !== 'uzivo') return;
    const list = data.sessions || [];
    render(view,
      h('div', { class: 'block-head' },
        h('h1', null, 'Uživo'),
        h('span', { class: 'count' }, `${list.length} ${list.length === 1 ? 'nastup' : 'nastupa'} · osveženo ${fmtDT(data.now)}`)),
      list.length
        ? h('div', { class: 'admin-grid' }, ...list.map((s) => liveCard(s, tick)))
        : h('div', { class: 'empty' }, icon('record'), 'Trenutno nema nastupa uživo.'));
    if (document.visibilityState === 'visible') liveTimer = setTimeout(tick, LIVE_EVERY);
  };
  await tick();
}

// ---------------------------------------------------------------------------
// Nastupi (istorija) i detalj
// ---------------------------------------------------------------------------

async function viewSessions() {
  const view = $('#view');
  const orgs = await loadOrgs();
  const fOrg = select([['', 'Sve organizacije'], ...orgs.map((o) => [o.id, o.name])], sessFilter.org);
  const fStatus = select([['', 'Svi statusi'], ['live', 'Uživo'], ['ended', 'Završeni'], ['scheduled', 'Zakazani']], sessFilter.status);
  const fFrom = h('input', { type: 'date', value: sessFilter.from });
  const fTo = h('input', { type: 'date', value: sessFilter.to });
  const results = h('div');

  const load = async () => {
    const filter = {};
    if (sessFilter.org) filter.org = sessFilter.org;
    if (sessFilter.status) filter.status = sessFilter.status;
    if (sessFilter.from) filter.from = sessFilter.from;
    if (sessFilter.to) filter.to = sessFilter.to;
    render(results, h('p', { class: 'muted' }, 'Učitavanje…'));
    const data = await api('admin_sessions', { p_filter: filter, p_limit: PAGE, p_offset: sessFilter.offset });
    if (!data) return;
    const rows = data.rows || [];
    render(results,
      h('p', { class: 'count' }, `Ukupno: ${data.total}`),
      rows.length
        ? h('ul', { class: 'list admin-rows' }, ...rows.map((s) => h('li', null,
          h('a', { class: 'admin-row', href: `#nastup/${s.id}` },
            h('span', { class: 'admin-row-main' },
              h('strong', null, s.title),
              h('span', { class: 'muted' }, ` ${sessionTitle(s)} · ${s.dj ? s.dj.name : ''}`)),
            h('span', { class: 'admin-row-meta' },
              `${s.evening || ''} · ${STATUS_LABEL[s.status] || s.status}${s.endReason ? ` (${END_LABEL[s.endReason] || s.endReason})` : ''}`
              + ` · ${s.guests} gostiju · ${s.proposals} predloga · ${s.played} pušteno`)))))
        : h('div', { class: 'empty' }, 'Nema nastupa za ovaj filter.'),
      pager(data.total, sessFilter.offset, PAGE, (o) => { sessFilter.offset = o; load(); }));
  };

  const apply = () => {
    sessFilter.org = fOrg.value;
    sessFilter.status = fStatus.value;
    sessFilter.from = fFrom.value;
    sessFilter.to = fTo.value;
    sessFilter.offset = 0;
    load();
  };
  for (const el of [fOrg, fStatus, fFrom, fTo]) el.addEventListener('change', apply);

  render(view,
    h('h1', null, 'Nastupi'),
    h('div', { class: 'admin-filters' },
      field('Organizacija', fOrg), field('Status', fStatus), field('Veče od', fFrom), field('Veče do', fTo)),
    results);
  load();
}

function pager(total, offset, size, go) {
  if (total <= size) return null;
  const page = Math.floor(offset / size) + 1;
  const pages = Math.ceil(total / size);
  return h('div', { class: 'row admin-pager' },
    h('button', { class: 'btn btn-ghost btn-small', type: 'button', disabled: offset <= 0, onclick: () => go(Math.max(0, offset - size)) }, 'Prethodna'),
    h('span', { class: 'count' }, `Strana ${page} od ${pages}`),
    h('button', { class: 'btn btn-ghost btn-small', type: 'button', disabled: offset + size >= total, onclick: () => go(offset + size) }, 'Sledeća'));
}

const EVENT_LABEL = {
  propose: 'predlog', vote: 'glas', unvote: 'povučen glas', boost: 'boost', coupon_fail: 'pogrešan kupon',
  redeem: 'kupon iskorišćen', hello: 'gost ušao', auto_end: 'automatski kraj', session_start: 'početak',
};

function eventText(e) {
  const kind = String(e.kind || '');
  const base = EVENT_LABEL[kind] || kind.replace(/^dj_/, 'DJ: ').replace(/_/g, ' ');
  const d = e.data && typeof e.data === 'object' ? e.data : {};
  const song = d.artist && d.title ? ` — ${d.artist} — ${d.title}` : '';
  const why = e.reason ? ` (${e.reason})` : '';
  const tbl = d.tbl ? ` · sto ${d.tbl}` : '';
  return `${base}${song}${tbl}${why}`;
}

async function viewSession(id) {
  const view = $('#view');
  const data = await api('admin_session', { p_session: id });
  if (!data) {
    render(view, h('div', { class: 'empty' }, 'Nastup ne postoji.'), h('a', { href: '#nastupi' }, 'Nazad na nastupe'));
    return;
  }
  const s = data.session;
  const st = data.state || {};
  const refresh = () => viewSession(id);
  const dur = s.startedAt ? fmtDur((s.endedAt || Date.now()) - s.startedAt) : '';
  const queue = Array.isArray(st.queue) ? st.queue : [];

  render(view,
    h('p', null, h('a', { href: '#nastupi' }, '← Nastupi')),
    h('div', { class: 'admin-card-head' },
      h('div', null,
        h('p', { class: 'admin-eyebrow' }, sessionTitle(s)),
        h('h1', null, s.title)),
      h('span', { class: 'badge' }, STATUS_LABEL[s.status] || s.status)),
    h('p', { class: 'muted' },
      `${s.dj ? s.dj.name : 'DJ'} · ${fmtDT(s.startedAt)}${s.endedAt ? ` – ${fmtDT(s.endedAt)}` : ''}${dur ? ` · ${dur}` : ''}`
      + `${s.endReason ? ` · kraj: ${END_LABEL[s.endReason] || s.endReason}` : ''}${s.paused ? ' · predlozi pauzirani' : ''}`),
    s.status === 'live'
      ? h('div', { class: 'row admin-actions' },
        h('button', { class: 'btn btn-ghost btn-small', type: 'button', onclick: async () => { if (await sessionAction(s, 'pause', !s.paused)) refresh(); } },
          s.paused ? 'Nastavi predloge' : 'Pauziraj predloge'),
        h('button', { class: 'btn btn-danger btn-small', type: 'button', onclick: async () => { if (await sessionAction(s, 'end')) refresh(); } },
          'Završi nastup'))
      : null,
    h('div', { class: 'stats admin-stats' },
      stat(s.guests, 'gostiju ukupno'),
      stat(s.proposals, 'predloga'),
      stat(s.played, 'pušteno'),
      stat(s.boosts, 'boost'),
      stat(data.coupons.length, 'kupona')),
    s.status === 'live'
      ? card(h('h2', null, 'Lista sada'),
        kv('Sada svira', st.nowPlaying ? `${st.nowPlaying.artist} — ${st.nowPlaying.title}` : '—'),
        queue.length
          ? h('ol', { class: 'admin-queue' }, ...queue.slice(0, 40).map((q) => h('li', null,
            `${q.artist} — ${q.title}`,
            h('span', { class: 'muted' }, ` · ${Object.keys(q.voters || {}).length} glas. · sto ${q.byTable || '—'}${q.boostAt ? ' · boost' : ''}`))))
          : h('p', { class: 'muted' }, 'Lista je prazna.'))
      : null,
    card(h('h2', null, `Pesme (${data.requests.length})`),
      data.requests.length
        ? h('div', { class: 'admin-table-wrap' }, h('table', { class: 'admin-table' },
          h('thead', null, h('tr', null, ...['Vreme', 'Pesma', 'Sto', 'Glasovi', 'Status', 'Posveta'].map((t) => h('th', null, t)))),
          h('tbody', null, ...data.requests.map((r) => h('tr', null,
            h('td', null, fmtDT(r.at)),
            h('td', null, `${r.artist} — ${r.title}`, r.boost ? h('span', { class: 'badge badge-boost' }, 'BOOST') : null),
            h('td', null, r.tbl ? String(r.tbl) : '—'),
            h('td', { class: 'num' }, String(r.votes)),
            h('td', null, { queued: 'na listi', played: `puštena ${fmtDT(r.playedAt)}`, rejected: 'odbijena', removed: 'uklonjena' }[r.status] || r.status),
            h('td', null, r.ded ? `${r.ded} (${{ pending: 'čeka', approved: 'odobrena', rejected: 'odbijena' }[r.dedStatus] || ''})` : ''))))))
        : h('p', { class: 'muted' }, 'Nema predloga.')),
    data.coupons.length
      ? card(h('h2', null, 'Iskorišćeni kuponi'),
        h('ul', { class: 'list admin-rows' }, ...data.coupons.map((c) => h('li', { class: 'admin-row' },
          h('span', { class: 'admin-row-main' }, h('strong', null, c.serial), ` ${c.song || ''}`),
          h('span', { class: 'admin-row-meta' }, fmtDT(c.at))))))
      : null,
    card(h('h2', null, `Vremenska linija (${data.events.length})`),
      data.events.length
        ? h('ol', { class: 'admin-timeline' }, ...data.events.map((e) => h('li', null,
          h('time', null, fmtDT(e.at)), ' ', eventText(e))))
        : h('p', { class: 'muted' }, 'Nema događaja.')));
}

// ---------------------------------------------------------------------------
// Organizacije
// ---------------------------------------------------------------------------

function qrLink(org, loc) {
  const q = new URLSearchParams({ org: org.slug, ime: loc ? `${org.name} · ${loc.name}` : org.name });
  if (loc) q.set('loc', loc.slug);
  return `/qr.html?${q.toString()}`;
}

function orgForm(onSaved) {
  const name = h('input', { type: 'text', maxlength: 80, required: true, autocomplete: 'off' });
  const slug = h('input', { type: 'text', maxlength: 40, required: true, autocomplete: 'off', pattern: '[a-z0-9]+(-[a-z0-9]+)*' });
  const prefix = h('input', { type: 'text', maxlength: 4, required: true, autocomplete: 'off', pattern: '[A-Za-z]{2,4}' });
  let slugTouched = false;
  name.addEventListener('input', () => {
    if (!slugTouched) slug.value = slugify(name.value);
  });
  slug.addEventListener('input', () => { slugTouched = true; });
  const err = h('p', { class: 'msg-err', role: 'alert' });
  const btn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Napravi organizaciju');
  const form = h('form', {
    class: 'admin-inline-form',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      if (!SLUG_RE.test(slug.value)) {
        err.textContent = 'Adresa: mala slova, brojevi i crtice (npr. puzzle-group).';
        return;
      }
      const ok = await confirmBox('Napraviti organizaciju?', `Adresa /a/${slug.value} se posle ne može menjati.`, 'Napravi');
      if (!ok) return;
      busy(btn, true);
      const res = await api('admin_org_save', { p_id: null, p_name: name.value, p_slug: slug.value, p_prefix: prefix.value.toUpperCase() });
      busy(btn, false);
      if (res && res.ok === false) {
        err.textContent = res.msg;
        return;
      }
      if (done(res, 'Organizacija je napravljena.')) onSaved();
    },
  },
  field('Naziv', name),
  field('Adresa (slug)', slug, 'Stalni QR vodi na /a/<adresa>. Ne menja se posle kreiranja.'),
  field('Oznaka za kupone', prefix, '2 do 4 slova, npr. PZ (serijski brojevi PZ-000123).'),
  err, btn);
  return form;
}

function locationForm(org, onSaved) {
  const name = h('input', { type: 'text', maxlength: 80, required: true, autocomplete: 'off' });
  const slug = h('input', { type: 'text', maxlength: 40, required: true, autocomplete: 'off' });
  const addr = h('input', { type: 'text', maxlength: 120, autocomplete: 'off' });
  let touched = false;
  name.addEventListener('input', () => { if (!touched) slug.value = slugify(name.value); });
  slug.addEventListener('input', () => { touched = true; });
  const err = h('p', { class: 'msg-err', role: 'alert' });
  return h('form', {
    class: 'admin-inline-form',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      if (!SLUG_RE.test(slug.value)) {
        err.textContent = 'Adresa: mala slova, brojevi i crtice.';
        return;
      }
      const res = await api('admin_location_save', { p_org: org.id, p_id: null, p_name: name.value, p_slug: slug.value, p_address: addr.value || null, p_active: true });
      if (res && res.ok === false) {
        err.textContent = res.msg;
        return;
      }
      if (done(res, 'Lokacija je dodata.')) onSaved();
    },
  },
  h('h4', null, 'Nova lokacija'),
  field('Naziv', name), field('Adresa (slug)', slug, `QR: /a/${org.slug}/<adresa>`), field('Ulica i broj (nije obavezno)', addr),
  err, h('button', { class: 'btn btn-ghost', type: 'submit' }, 'Dodaj lokaciju'));
}

function memberForms(org, djs, onSaved) {
  const inOrg = new Set(org.members.map((m) => m.id));
  const free = djs.filter((d) => !inOrg.has(d.id));
  const pick = select([['', 'Izaberi DJ-a'], ...free.map((d) => [d.id, `${d.name} (${d.email || ''})`])], '');
  const pickRole = select([['dj', 'DJ'], ['org_admin', 'Admin organizacije']], 'dj');
  const addExisting = h('form', {
    class: 'admin-inline-form',
    onsubmit: async (e) => {
      e.preventDefault();
      if (!pick.value) return;
      const res = await api('admin_member_set', { p_org: org.id, p_user: pick.value, p_role: pickRole.value });
      if (done(res, 'DJ je dodat.')) onSaved();
    },
  }, h('h4', null, 'Dodaj postojećeg DJ-a'), field('DJ', pick), field('Uloga', pickRole),
  h('button', { class: 'btn btn-ghost', type: 'submit', disabled: !free.length }, 'Dodaj'));

  const email = h('input', { type: 'email', maxlength: 254, required: true, autocomplete: 'off' });
  const name = h('input', { type: 'text', maxlength: 60, required: true, autocomplete: 'off' });
  const role = select([['dj', 'DJ'], ['org_admin', 'Admin organizacije']], 'dj');
  const out = h('div');
  const btn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Napravi nalog');
  const createNew = h('form', {
    class: 'admin-inline-form',
    onsubmit: async (e) => {
      e.preventDefault();
      busy(btn, true);
      const res = await callUsers({ action: 'create', email: email.value, name: name.value, org: org.id, role: role.value });
      busy(btn, false);
      if (!res.ok) {
        render(out, h('p', { class: 'msg-err', role: 'alert' }, res.msg || 'Nalog nije napravljen.'));
        return;
      }
      const who = email.value;
      email.value = '';
      name.value = '';
      djsCache = null;
      orgsCache = null;
      render(out, secretBox(`Nalog ${who} — lozinka:`, 'Lozinka se vidi samo sada. Pošalji je DJ-u; posle prijave može da je promeni u panelu (Nalog).', res.password));
      onSaved(out);
    },
  }, h('h4', null, 'Napravi DJ nalog'), field('Mejl', email), field('Ime (prikazuje se gostima)', name), field('Uloga', role), btn, out);
  return [addExisting, createNew];
}

function orgCard(o, djs, reload) {
  const statusSel = select([['active', 'Aktivna'], ['paused', 'Pauzirana (gosti vide „Trenutno nedostupno”)'], ['archived', 'Arhivirana']], o.status);
  statusSel.addEventListener('change', async () => {
    const next = statusSel.value;
    const ok = await confirmBox('Promeniti status?', `${o.name}: ${STATUS_LABEL[next]}.`, 'Promeni');
    if (!ok) {
      statusSel.value = o.status;
      return;
    }
    const res = await api('admin_org_status', { p_id: o.id, p_status: next });
    if (done(res, 'Status je promenjen.')) reload();
    else statusSel.value = o.status;
  });

  const rename = h('input', { type: 'text', value: o.name, maxlength: 80 });
  const renameForm = h('form', {
    class: 'admin-inline-form admin-inline-row',
    onsubmit: async (e) => {
      e.preventDefault();
      if (rename.value.trim() === o.name) return;
      const res = await api('admin_org_save', { p_id: o.id, p_name: rename.value, p_slug: null, p_prefix: null });
      if (done(res, 'Naziv je sačuvan.')) reload();
    },
  }, field('Naziv', rename), h('button', { class: 'btn btn-ghost', type: 'submit' }, 'Sačuvaj'));

  const link = `${location.origin}/a/${o.slug}`;
  return h('details', { class: 'admin-card admin-org', open: o.__open || undefined },
    h('summary', null,
      h('span', { class: 'admin-org-name' }, o.name),
      h('span', { class: 'muted' }, ` /a/${o.slug} · ${STATUS_LABEL[o.status]} · ${o.live} uživo · ${o.sessions} nastupa`)),
    h('div', { class: 'admin-org-body' },
      h('div', { class: 'row admin-actions' },
        h('a', { class: 'btn btn-ghost btn-small', href: link, target: '_blank', rel: 'noopener' }, icon('link'), 'Stalni link'),
        h('a', { class: 'btn btn-ghost btn-small', href: qrLink(o), target: '_blank', rel: 'noopener' }, icon('print'), 'QR kartice'),
        h('button', { class: 'btn btn-ghost btn-small', type: 'button', onclick: async () => snackbar((await copyText(link)) ? 'Link je kopiran.' : 'Kopiranje nije uspelo.') }, 'Kopiraj link')),
      kv('Oznaka kupona', o.prefix),
      renameForm,
      field('Status', statusSel),

      h('h3', null, `Lokacije (${o.locations.length})`),
      o.locations.length
        ? h('ul', { class: 'list admin-rows' }, ...o.locations.map((l) => h('li', { class: 'admin-row' },
          h('span', { class: 'admin-row-main' }, h('strong', null, l.name), h('span', { class: 'muted' }, ` /a/${o.slug}/${l.slug}${l.address ? ` · ${l.address}` : ''}${l.active ? '' : ' · neaktivna'}`)),
          h('span', { class: 'row' },
            h('a', { class: 'btn btn-ghost btn-small', href: qrLink(o, l), target: '_blank', rel: 'noopener' }, 'QR'),
            h('button', {
              class: 'btn btn-quiet btn-small', type: 'button',
              onclick: async () => {
                const res = await api('admin_location_save', { p_org: o.id, p_id: l.id, p_name: l.name, p_slug: null, p_address: l.address, p_active: !l.active });
                if (done(res, l.active ? 'Lokacija je isključena.' : 'Lokacija je uključena.')) reload();
              },
            }, l.active ? 'Isključi' : 'Uključi')))))
        : h('p', { class: 'muted' }, 'Nema lokacija. Stalni QR organizacije radi i bez njih.'),
      locationForm(o, reload),

      h('h3', null, `Članovi (${o.members.length})`),
      o.members.length
        ? h('ul', { class: 'list admin-rows' }, ...o.members.map((m) => h('li', { class: 'admin-row' },
          h('span', { class: 'admin-row-main' }, h('strong', null, m.name || '—'), h('span', { class: 'muted' }, ` ${m.email || ''} · ${ROLE_LABEL[m.role] || m.role}${m.status === 'blocked' ? ' · blokiran' : ''}`)),
          h('button', {
            class: 'btn btn-quiet btn-small', type: 'button',
            onclick: async () => {
              const ok = await confirmBox('Ukloniti iz organizacije?', `${m.name || m.email} više neće moći da pokrene nastup za ${o.name}.`, 'Ukloni');
              if (!ok) return;
              const res = await api('admin_member_set', { p_org: o.id, p_user: m.id, p_role: null });
              if (done(res, 'Uklonjen.')) reload();
            },
          }, 'Ukloni'))))
        : h('p', { class: 'muted' }, 'Nema članova.'),
      ...memberForms(o, djs, (keep) => reload(keep))));
}

async function viewOrgs(keepOpen = null, extra = null) {
  const view = $('#view');
  const [orgs, djs] = await Promise.all([loadOrgs(true), loadDjs(true)]);
  const reload = (out) => {
    const open = $all('details.admin-org[open]').map((d) => d.dataset.id);
    viewOrgs(open, out instanceof HTMLElement ? out : null);
  };
  const cards = orgs.map((o) => {
    const c = orgCard(o, djs, reload);
    c.dataset.id = o.id;
    if (keepOpen && keepOpen.includes(o.id)) c.open = true;
    return c;
  });
  render(view,
    h('h1', null, 'Organizacije'),
    extra,
    cards.length ? h('div', { class: 'admin-stack' }, ...cards) : h('div', { class: 'empty' }, 'Još nema organizacija.'),
    h('details', { class: 'admin-card' }, h('summary', null, h('span', { class: 'admin-org-name' }, '+ Nova organizacija')),
      orgForm(() => viewOrgs())));
}

// ---------------------------------------------------------------------------
// DJ-evi
// ---------------------------------------------------------------------------

async function viewDjs(extra = null) {
  const view = $('#view');
  const djs = await loadDjs(true);
  render(view,
    h('h1', null, 'DJ-evi'),
    h('p', { class: 'muted' }, 'Nalog se pravi u Organizacije → organizacija → Napravi DJ nalog.'),
    extra,
    djs.length
      ? h('div', { class: 'admin-stack' }, ...djs.map((d) => {
        const nameIn = h('input', { type: 'text', value: d.name, maxlength: 60 });
        return h('details', { class: 'admin-card' },
          h('summary', null,
            h('span', { class: 'admin-org-name' }, d.name),
            h('span', { class: 'muted' }, ` ${d.email || ''}${d.status === 'blocked' ? ' · BLOKIRAN' : ''} · ${d.sessions} nastupa`)),
          h('div', { class: 'admin-org-body' },
            kv('Organizacije', d.orgs.length ? d.orgs.map((o) => `${o.name} (${ROLE_LABEL[o.role] || o.role})`).join(', ') : '—'),
            kv('Prosečno gostiju', d.avgGuests == null ? '—' : String(d.avgGuests)),
            kv('Poslednji nastup', fmtDT(d.lastSession)),
            kv('Poslednja prijava', fmtDT(d.lastSignIn)),
            h('form', {
              class: 'admin-inline-form admin-inline-row',
              onsubmit: async (e) => {
                e.preventDefault();
                const res = await api('admin_dj_update', { p_user: d.id, p_name: nameIn.value, p_status: null });
                if (done(res, 'Ime je sačuvano.')) viewDjs();
              },
            }, field('Ime', nameIn), h('button', { class: 'btn btn-ghost', type: 'submit' }, 'Sačuvaj')),
            h('div', { class: 'row admin-actions' },
              h('button', {
                class: d.status === 'blocked' ? 'btn btn-ghost btn-small' : 'btn btn-danger btn-small', type: 'button',
                onclick: async () => {
                  const block = d.status !== 'blocked';
                  const ok = await confirmBox(block ? 'Blokirati DJ-a?' : 'Odblokirati DJ-a?',
                    block ? `${d.name} ne može da pokrene nastup, a aktivni nastup se odmah završava.` : `${d.name} ponovo može da nastupa.`,
                    block ? 'Blokiraj' : 'Odblokiraj');
                  if (!ok) return;
                  const res = await api('admin_dj_update', { p_user: d.id, p_name: null, p_status: block ? 'blocked' : 'active' });
                  if (done(res, block ? 'Blokiran.' : 'Odblokiran.')) viewDjs();
                },
              }, d.status === 'blocked' ? 'Odblokiraj' : 'Blokiraj'),
              h('button', {
                class: 'btn btn-ghost btn-small', type: 'button',
                onclick: async () => {
                  const ok = await confirmBox('Nova lozinka?', `Stara lozinka za ${d.name} prestaje da važi.`, 'Napravi novu');
                  if (!ok) return;
                  const res = await callUsers({ action: 'reset', userId: d.id });
                  if (!res.ok) {
                    snackbar(res.msg || 'Nije uspelo.', { tone: 'tone-err' });
                    return;
                  }
                  viewDjs(secretBox(`Nova lozinka za ${d.email || d.name}:`, 'Vidi se samo sada.', res.password));
                },
              }, 'Nova lozinka'))));
      }))
      : h('div', { class: 'empty' }, 'Još nema DJ-eva.'));
}

// ---------------------------------------------------------------------------
// Kuponi (osnovno; puna štampa i /k/ u fazi 2)
// ---------------------------------------------------------------------------

function printCodes(res) {
  const list = res.coupons || [];
  const sheet = h('div', { class: 'admin-print', id: 'admin-print' },
    h('h2', null, `${res.org.name} · ${res.name}`),
    h('p', null, `Super Boost kuponi · ${list.length} kom.${res.expires ? ` · važe do ${new Date(res.expires).toLocaleDateString('sr-Latn')}` : ''}`),
    h('div', { class: 'admin-print-grid' }, ...list.map((c) => h('div', { class: 'admin-print-slip' },
      h('span', { class: 'admin-print-serial' }, c.serial),
      h('span', { class: 'admin-print-code' }, `${c.code.slice(0, 4)}-${c.code.slice(4)}`)))));
  return sheet;
}

async function viewCoupons(extra = null) {
  const view = $('#view');
  const orgs = (await loadOrgs()).filter((o) => o.status !== 'archived');
  if (!couponOrg && orgs.length) couponOrg = orgs[0].id;
  const orgSel = select(orgs.map((o) => [o.id, o.name]), couponOrg);
  orgSel.addEventListener('change', () => { couponOrg = orgSel.value; viewCoupons(); });

  const name = h('input', { type: 'text', maxlength: 80, required: true, value: `Serija ${new Date().toLocaleDateString('sr-Latn')}` });
  const size = h('input', { type: 'number', min: 1, max: 500, value: 40, required: true });
  const exp = h('input', { type: 'date' });
  const btn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Napravi seriju');
  const createForm = h('form', {
    class: 'admin-inline-form',
    onsubmit: async (e) => {
      e.preventDefault();
      if (!couponOrg) return;
      const n = parseInt(size.value, 10);
      const ok = await confirmBox(`Napraviti ${n} kupona?`, 'Kodovi se prikazuju SAMO JEDNOM, odmah posle pravljenja. Odštampaj ih ili sačuvaj kao PDF pre zatvaranja stranice.', 'Napravi');
      if (!ok) return;
      busy(btn, true);
      const expires = exp.value ? new Date(`${exp.value}T23:59:59`).toISOString() : null;
      const res = await api('admin_coupon_batch_create', { p_org: couponOrg, p_name: name.value, p_size: n, p_expires: expires });
      busy(btn, false);
      if (!done(res)) return;
      const sheet = printCodes(res);
      viewCoupons(h('div', { class: 'admin-card admin-once' },
        h('div', { class: 'banner banner-warn' }, icon('alert'), 'Kodovi se vide samo sada. Odštampaj ih (ili „Sačuvaj kao PDF”) pre nego što napustiš stranicu.'),
        h('div', { class: 'row admin-actions' },
          h('button', { class: 'btn btn-primary', type: 'button', onclick: () => window.print() }, icon('print'), 'Štampaj kodove'),
          h('button', {
            class: 'btn btn-ghost', type: 'button',
            onclick: async () => {
              const sure = await confirmBox('Sakriti kodove?', 'Posle ovoga se više ne mogu videti.', 'Sakrij');
              if (sure) viewCoupons();
            },
          }, 'Gotovo, sakrij')),
        sheet));
    },
  }, h('h3', null, 'Nova serija'), field('Naziv serije', name), field('Broj kupona (1–500)', size), field('Važi do (nije obavezno)', exp), btn);

  const batches = couponOrg ? ((await api('admin_coupon_batches', { p_org: couponOrg })) || []) : [];

  const fromIn = h('input', { type: 'text', placeholder: 'PZ-000001', maxlength: 11 });
  const toIn = h('input', { type: 'text', placeholder: 'PZ-000010 (nije obavezno)', maxlength: 11 });
  const soldForm = h('form', {
    class: 'admin-inline-form',
    onsubmit: async (e) => {
      e.preventDefault();
      const res = await api('admin_coupon_mark_sold', { p_org: couponOrg, p_from: fromIn.value, p_to: toIn.value || null });
      if (done(res)) {
        snackbar(`Označeno kao prodato: ${res.n}.`);
        viewCoupons();
      }
    },
  }, h('h3', null, 'Označi prodate'), field('Od serijskog broja', fromIn), field('Do serijskog broja', toIn),
  h('button', { class: 'btn btn-ghost', type: 'submit' }, 'Označi'));

  render(view,
    h('h1', null, 'Kuponi'),
    orgs.length ? field('Organizacija', orgSel) : h('div', { class: 'empty' }, 'Prvo napravi organizaciju.'),
    extra,
    orgs.length ? h('div', { class: 'admin-grid' }, card(createForm), card(soldForm)) : null,
    orgs.length ? h('h2', null, `Serije (${batches.length})`) : null,
    batches.length
      ? h('div', { class: 'admin-stack' }, ...batches.map((b) => batchCard(b)))
      : (orgs.length ? h('p', { class: 'muted' }, 'Nema serija.') : null));
}

function batchCard(b) {
  const c = b.counts || {};
  const list = h('div');
  let offset = 0;
  const loadList = async () => {
    const data = await api('admin_coupons', { p_batch: b.id, p_limit: 100, p_offset: offset });
    if (!data) return;
    render(list,
      h('div', { class: 'admin-table-wrap' }, h('table', { class: 'admin-table' },
        h('thead', null, h('tr', null, ...['Serijski', 'Status', 'Prodat', 'Iskorišćen', 'Pesma', ''].map((t) => h('th', null, t)))),
        h('tbody', null, ...(data.rows || []).map((r) => h('tr', null,
          h('td', null, r.serial),
          h('td', null, COUPON_LABEL[r.status] || r.status),
          h('td', null, r.soldAt ? fmtDT(r.soldAt) : ''),
          h('td', null, r.redeemedAt ? fmtDT(r.redeemedAt) : ''),
          h('td', null, r.song || '', r.session ? h('a', { href: `#nastup/${r.session.id}` }, ` (${r.session.title})`) : null),
          h('td', null, r.status === 'unused' || r.status === 'sold'
            ? h('button', {
              class: 'btn btn-quiet btn-small', type: 'button',
              onclick: async () => {
                const ok = await confirmBox(`Poništiti ${r.serial}?`, 'Kupon više neće raditi.', 'Poništi');
                if (!ok) return;
                const res = await api('admin_coupon_void', { p_coupon: r.id, p_batch: null });
                if (done(res, 'Poništen.')) loadList();
              },
            }, 'Poništi')
            : '')))))),
      pager(data.total, offset, 100, (o) => { offset = o; loadList(); }));
  };
  const det = h('details', { class: 'admin-card' },
    h('summary', null,
      h('span', { class: 'admin-org-name' }, b.name),
      h('span', { class: 'muted' }, ` ${b.from || ''} – ${b.to || ''} · ${b.size} kom. · ${b.status === 'void' ? 'PONIŠTENA · ' : ''}`
        + `neprodato ${c.unused || 0}, prodato ${c.sold || 0}, iskorišćeno ${c.redeemed || 0}, poništeno ${c.void || 0}`
        + `${b.expires ? ` · važi do ${new Date(b.expires).toLocaleDateString('sr-Latn')}` : ''}`)),
    h('div', { class: 'admin-org-body' },
      b.status !== 'void'
        ? h('div', { class: 'row admin-actions' }, h('button', {
          class: 'btn btn-danger btn-small', type: 'button',
          onclick: async () => {
            const ok = await confirmBox('Poništiti celu seriju?', 'Neiskorišćeni kuponi iz serije prestaju da rade. Iskorišćeni ostaju u istoriji.', 'Poništi seriju');
            if (!ok) return;
            const res = await api('admin_coupon_void', { p_coupon: null, p_batch: b.id });
            if (done(res)) {
              snackbar(`Poništeno: ${res.n}.`);
              viewCoupons();
            }
          },
        }, 'Poništi seriju'))
        : null,
      list));
  det.addEventListener('toggle', () => { if (det.open && !list.firstChild) loadList(); });
  return det;
}

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

function shortJson(v) {
  if (v == null) return '';
  const s = JSON.stringify(v);
  return s.length > 160 ? `${s.slice(0, 157)}…` : s;
}

async function viewAudit() {
  const view = $('#view');
  const data = await api('admin_audit', { p_limit: 100, p_offset: auditOffset });
  if (!data) return;
  render(view,
    h('h1', null, 'Audit'),
    h('p', { class: 'count' }, `Ukupno: ${data.total}`),
    (data.rows || []).length
      ? h('div', { class: 'admin-table-wrap' }, h('table', { class: 'admin-table' },
        h('thead', null, h('tr', null, ...['Vreme', 'Ko', 'Akcija', 'Cilj', 'Pre', 'Posle'].map((t) => h('th', null, t)))),
        h('tbody', null, ...data.rows.map((r) => h('tr', null,
          h('td', null, fmtDT(r.at)),
          h('td', null, r.actor || '—'),
          h('td', null, r.action),
          h('td', null, `${r.type}${r.target ? ` ${r.target}` : ''}`),
          h('td', { class: 'admin-json' }, shortJson(r.before)),
          h('td', { class: 'admin-json' }, shortJson(r.after)))))))
      : h('div', { class: 'empty' }, 'Nema zapisa.'),
    pager(data.total, auditOffset, 100, (o) => { auditOffset = o; viewAudit(); }));
}

// ---------------------------------------------------------------------------

async function init() {
  try {
    sb = await getClient({ detectUrl: true });
  } catch (e) {
    showFatal('Nema veze', libErrorText());
    return;
  }
  bindAuth();
  if (HASH_ERROR) {
    screen('login');
    $('#login-error').textContent = 'Link za lozinku je istekao ili je već iskorišćen. Zatraži novi.';
    history.replaceState(null, '', '/admin');
    return;
  }
  sb.auth.onAuthStateChange((ev) => {
    if (ev === 'SIGNED_OUT') {
      me = null;
      stopLive();
      screen('login');
    }
  });
  window.addEventListener('hashchange', () => {
    if (/access_token|type=recovery/.test(location.hash)) return;
    route();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !liveTimer && me && (location.hash === '' || location.hash === '#uzivo')) route();
  });
  await enter();
  if (/access_token|type=recovery/.test(location.hash)) history.replaceState(null, '', '/admin');
}

init();
