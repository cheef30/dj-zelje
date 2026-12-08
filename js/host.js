// js/host.js — „mozak” DJ panela. Ne dira DOM: UI (ui-dj.js) poziva metode i sluša onChange/onStatus.
//  * Host       — DEMO: celo stanje u memoriji ovog taba (js/logic.js), TV preko BroadcastChannel-a.
//  * CloudHost  — pravi nastup: sudija je server (RPC), stanje stiže preko DjNet-a (js/net.js).
// Oba imaju iste metode i isti oblik stanja, pa ui-dj.js ne zna razliku.
import * as L from './logic.js';
import { DjNet, DEMO_CHANNEL } from './net.js';
import { NET } from './config.js';
import { randInt } from './storage.js';

export const KEYS = Object.freeze({
  state: 'djz_state',
  codes: 'djz_codes',
  archive: 'djz_archive',
  rand: 'djz_peer_rand',
});

function looksLikeState(s) {
  return s && typeof s === 'object' && s.v === 1 && Array.isArray(s.queue) && Array.isArray(s.history) &&
    s.settings && typeof s.settings === 'object' && s.guests && typeof s.guests === 'object' &&
    s.tables && typeof s.tables === 'object' && Array.isArray(s.banned) && Array.isArray(s.tvDed);
}

function looksLikeCodes(c) {
  return c && typeof c === 'object' && c.v === 1 && c.codes && typeof c.codes === 'object';
}

export class Host {
  /**
   * @param {object} o
   * @param {object} o.store    createStore(...)
   * @param {boolean} o.demo    demo režim (bez čuvanja, TV preko BroadcastChannel-a)
   * @param {Function} o.onChange   poziva se posle svake promene stanja
   * @param {Function} o.onStatus   (status) mrežni status
   * @param {Function} o.onPeople   broj povezanih gostiju/TV-a se promenio
   */
  constructor({ store, demo = false, onChange, onStatus, onPeople }) {
    this.store = store;
    this.demo = demo;
    this.onChange = onChange || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onPeople = onPeople || (() => {});

    const saved = demo ? null : store.get(KEYS.state);
    this.state = looksLikeState(saved) ? saved : L.createState('');
    const savedCodes = demo ? null : store.get(KEYS.codes);
    this.codes = looksLikeCodes(savedCodes) ? savedCodes : L.createCodeStore();
    const arch = demo ? null : store.get(KEYS.archive);
    this.archive = Array.isArray(arch) ? arch : [];

    this.net = null;
    this.netStatus = 'idle';
    this.peerId = null;
    this.metas = new Map(); // uid → { role, table, lastSeen, rate }
    this._seq = 0;
    this._lastFlush = 0;
    this._flushTimer = null;
    this.bc = null;
    if (demo && 'BroadcastChannel' in window) {
      this.bc = new BroadcastChannel(DEMO_CHANNEL);
      this.bc.onmessage = (e) => {
        if (e.data && e.data.t === 'hello') this._postDemoTv();
      };
    }
  }

  get active() {
    return this.state.active;
  }

  // ---- ime i peer ID ------------------------------------------------------

  setName(name) {
    this.state.name = String(name || '').trim().slice(0, 80);
    this.save();
  }

  /** Stabilan ID: nasumični deo se pravi jednom i čuva, da odštampani QR kodovi važe i sutra. */
  computePeerId() {
    if (this.demo) {
      if (!this._demoRand) this._demoRand = L.randomToken(6, L.PEER_RAND_ALPHABET, randInt);
      return `djz-demo-${this._demoRand}`;
    }
    let rand = this.store.get(KEYS.rand);
    if (typeof rand !== 'string' || !/^[a-z0-9]{6}$/.test(rand)) {
      rand = L.randomToken(6, L.PEER_RAND_ALPHABET, randInt);
      this.store.set(KEYS.rand, rand);
    }
    return L.makePeerId(this.state.name, rand);
  }

  // ---- nastup -------------------------------------------------------------

  /** Počni (ili nastavi posle osvežavanja) nastup. */
  start() {
    L.startSession(this.state, Date.now());
    this.peerId = this.computePeerId();
    this.save();
    this.onChange();
    return this._startNet();
  }

  /** Demo radi bez mreže: „uživo” je odmah, TV dobija stanje preko BroadcastChannel-a. */
  _startNet() {
    this._setStatus('live');
    this._postDemoTv();
    return Promise.resolve();
  }

  _setStatus(s) {
    this.netStatus = s;
    this.onStatus(s);
  }

  retryNet() {}

  revive() {}

  /** Kraj nastupa: poruka svima, uništi peer, arhiviraj listu. Kodovi ostaju. */
  async end() {
    if (this.bc) this.bc.postMessage({ t: 'session_ended' });
    clearInterval(this._peopleTimer);
    this.metas.clear();
    clearTimeout(this._flushTimer);
    this._flushTimer = null;
    const { archive, next } = L.endSession(this.state, Date.now());
    if (archive.history.length || archive.stats.proposals) {
      this.archive.unshift(archive);
      if (this.archive.length > L.LIMITS.ARCHIVE_MAX) this.archive.length = L.LIMITS.ARCHIVE_MAX;
      if (!this.demo) this.store.set(KEYS.archive, this.archive);
    }
    this.state = next;
    this.save();
    this._setStatus('idle');
    this.onPeople();
    this.onChange();
  }

  // ---- čuvanje i slanje ---------------------------------------------------

  save() {
    if (this.demo) return;
    this.store.set(KEYS.state, this.state);
  }

  saveCodes() {
    if (this.demo) return;
    this.store.set(KEYS.codes, this.codes);
  }

  /** Svaka promena: sačuvaj odmah, pošalji grupisano (najviše jednom u 300 ms). */
  _changed({ codes = false } = {}) {
    this.save();
    if (codes) this.saveCodes();
    this.scheduleBroadcast();
    this.onChange();
  }

  scheduleBroadcast() {
    if (this._flushTimer) return;
    const wait = Math.max(0, this._lastFlush + NET.broadcastThrottle - Date.now());
    this._flushTimer = setTimeout(() => {
      this._flushTimer = null;
      this.flush();
    }, wait);
  }

  flush() {
    this._lastFlush = Date.now();
    if (!this.state.active) return;
    const now = Date.now();
    this._postDemoTv();
    void now;
  }

  _postDemoTv() {
    if (!this.bc || !this.state.active) return;
    const s = L.publicState(this.state, Date.now(), 'tv');
    this.bc.postMessage({ t: 'state', seq: ++this._seq, s, pid: this.netStatus === 'live' ? this.peerId : null });
  }

  /** Demo: simulirani gost prolazi kroz ISTU validaciju i logiku, bez mreže. */
  handleLocal(ctx, raw) {
    const now = Date.now();
    const msg = L.validateGuestMessage(raw, 'guest');
    if (!msg) return { ok: false, msg: L.MSG.badInput };
    if (msg.t === 'hello') {
      L.registerGuest(this.state, msg.gid, now);
      this._changed();
      return { ok: true };
    }
    const res = L.applyGuestRequest(this.state, this.codes, ctx, msg, now);
    if (res.changed) this._changed({ codes: !!res.codesChanged });
    return res;
  }

  // ---- brojanje ------------------------------------------------------------

  /** Koliko gostiju i TV-a se javilo u poslednjih 5 minuta. */
  people() {
    const now = Date.now();
    let guests = 0;
    let tv = 0;
    for (const m of this.metas.values()) {
      if (now - m.lastSeen > NET.peopleWindow) continue;
      if (m.role === 'tv') tv++;
      else guests++;
    }
    return { guests, tv };
  }

  // ---- akcije DJ-a -----------------------------------------------------------

  /** Vraća snimak za „Poništi” (ili null). */
  played(id) {
    const snap = L.playItem(this.state, id, Date.now());
    if (snap) this._changed();
    return snap;
  }

  undoPlayed(snap) {
    const ok = L.undoPlayed(this.state, snap);
    if (ok) this._changed();
    return ok;
  }

  reject(id) {
    const snap = L.rejectItem(this.state, id, Date.now());
    if (snap) this._changed();
    return snap;
  }

  undoReject(snap) {
    const ok = L.undoReject(this.state, snap);
    this._changed();
    return ok;
  }

  banSong(id) {
    const item = L.banSongItem(this.state, id);
    if (item) this._changed();
    return item;
  }

  banArtist(name) {
    const n = L.banArtist(this.state, name);
    this._changed();
    return n;
  }

  unban(index) {
    if (L.unban(this.state, index)) this._changed();
  }

  approveDed(id) {
    if (L.approveDedication(this.state, id, Date.now())) this._changed();
  }

  rejectDed(id) {
    if (L.rejectDedication(this.state, id)) this._changed();
  }

  setPaused(p) {
    L.setPaused(this.state, p);
    this._changed();
  }

  setMaxPerHour(n) {
    L.setMaxPerHour(this.state, n);
    this._changed();
  }

  setCooldown(n) {
    L.setCooldown(this.state, n);
    this._changed();
  }

  generateCodes(n) {
    const list = L.generateCodes(this.codes, n, Date.now(), randInt);
    this.saveCodes();
    this.onChange();
    return list;
  }

  clearCodes() {
    this.codes = L.createCodeStore();
    this.saveCodes();
    this.onChange();
  }
}

// ---------------------------------------------------------------------------
// CloudHost — pravi nastup. Sudija je server; ovde je samo poslednje stanje sa servera
// i akcije DJ-a (RPC dj_action). Akcije se odmah prikazuju lokalno, a server ih potvrđuje
// novim stanjem za ~100–300 ms (ako ih odbije, stanje se vraća na serversko).
// ---------------------------------------------------------------------------

export class CloudHost {
  /**
   * @param {object} o
   * @param {object} o.sb          Supabase klijent (prijavljen DJ)
   * @param {Function} o.onChange  posle svake promene stanja
   * @param {Function} o.onStatus  (status) veza: connecting | live | reconnecting | server-down | ended
   * @param {Function} o.onError   (poruka) akcija nije prošla
   */
  constructor({ sb, onChange, onStatus, onError }) {
    this.sb = sb;
    this.onChange = onChange || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onError = onError || (() => {});
    this.net = null;
    this.state = null;
    this.netStatus = 'idle';
    this.sessionId = null;
    this.demo = false;
  }

  get active() {
    return !!(this.state && this.state.active);
  }

  /** Poveži panel sa nastupom (posle „Počni nastup” ili posle osvežavanja stranice). */
  attach(sessionId) {
    this.detach();
    this.sessionId = sessionId;
    const net = new DjNet(this.sb, sessionId);
    this.net = net;
    net.on('state', (st) => {
      this.state = st;
      this.onChange();
    });
    net.on('status', (s) => {
      this.netStatus = s;
      this.onStatus(s);
    });
    net.start();
  }

  detach() {
    if (this.net) this.net.stop();
    this.net = null;
    this.state = null;
    this.sessionId = null;
    this.netStatus = 'idle';
  }

  people() {
    const p = this.state && this.state.people;
    return { guests: (p && p.guests) || 0, tv: (p && p.tv) || 0 };
  }

  retryNet() {
    if (this.net) this.net.revive();
  }

  revive() {
    if (this.net) this.net.revive();
  }

  _find(id) {
    return this.state ? L.findItem(this.state, id) : null;
  }

  /** Lokalna izmena odmah (server šalje pravo stanje odmah posle). */
  _local(fn) {
    if (!this.state) return;
    fn(this.state);
    this.onChange();
  }

  async _act(name, args, failMsg) {
    if (!this.net) return { ok: false };
    const r = await this.net.action(name, args);
    if (!r.ok && failMsg) this.onError(r.error ? 'Nema veze sa serverom. Pokušaj ponovo.' : failMsg);
    if (!r.ok) this.net.refresh();
    return r;
  }

  /** Pušteno. Vraća snimak za „Poništi” ({ item }) ili null. */
  played(id) {
    const item = this._find(id);
    if (!item) return null;
    this._local((st) => {
      st.queue = st.queue.filter((x) => x.id !== id);
      st.nowPlaying = { id: item.id, artist: item.artist, title: item.title, cover: item.cover, at: Date.now(), boosted: item.boostAt > 0 };
    });
    this._act('play', { id }, 'Pesma nije označena kao puštena.');
    return { item };
  }

  /** Vraća Promise<boolean>. */
  async undoPlayed(snap) {
    if (!snap || !snap.item) return false;
    const r = await this._act('undo_play', { id: snap.item.id });
    return !!r.ok;
  }

  reject(id) {
    const item = this._find(id);
    if (!item) return null;
    this._local((st) => {
      st.queue = st.queue.filter((x) => x.id !== id);
    });
    this._act('reject', { id }, 'Pesma nije odbijena.');
    return { item };
  }

  async undoReject(snap) {
    if (!snap || !snap.item) return false;
    const r = await this._act('undo_reject', { id: snap.item.id });
    return !!r.ok;
  }

  banSong(id) {
    const item = this._find(id);
    if (!item) return null;
    this._local((st) => {
      st.queue = st.queue.filter((x) => x.id !== id);
    });
    this._act('ban_song', { id }, 'Zabrana nije sačuvana.');
    return item;
  }

  /** Vraća Promise<broj sklonjenih pesama>. */
  async banArtist(name) {
    const r = await this._act('ban_artist', { artist: String(name || '') }, 'Zabrana nije sačuvana.');
    return r.ok ? r.n : 0;
  }

  unban(index) {
    const b = this.state && this.state.banned[index];
    if (!b) return;
    this._local((st) => {
      st.banned = st.banned.filter((x) => x !== b);
    });
    this._act('unban', { ban: b.id }, 'Zabrana nije uklonjena.');
  }

  approveDed(id) {
    this._local((st) => {
      const it = L.findItem(st, id);
      if (it && it.ded) it.ded.status = 'approved';
    });
    this._act('ded_approve', { id }, 'Posveta nije odobrena.');
  }

  rejectDed(id) {
    this._local((st) => {
      const it = L.findItem(st, id);
      if (it && it.ded) it.ded.status = 'rejected';
    });
    this._act('ded_reject', { id }, 'Posveta nije odbijena.');
  }

  setPaused(p) {
    this._local((st) => {
      st.paused = !!p;
    });
    this._act('pause', { paused: !!p }, 'Pauza nije sačuvana.');
  }

  setMaxPerHour(n) {
    this._act('settings', { maxPerHour: Number(n) }, 'Podešavanje nije sačuvano.');
  }

  setCooldown(n) {
    this._act('settings', { cooldownMin: Number(n) }, 'Podešavanje nije sačuvano.');
  }

  /** Kraj nastupa. Vraća Promise<boolean>. */
  async end() {
    const r = await this._act('end', {}, 'Nastup nije završen. Pokušaj ponovo.');
    if (r.ok) this.detach();
    this.onChange();
    return !!r.ok;
  }
}
