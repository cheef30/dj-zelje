// js/host.js — „mozak” DJ panela: stanje, čuvanje, provera zahteva, slanje stanja.
// Ne dira DOM. UI (ui-dj.js) samo poziva metode i sluša onChange/onStatus.
import * as L from './logic.js';
import { HostNet, DEMO_CHANNEL } from './net.js';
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

  _startNet() {
    if (this.net) return Promise.resolve();
    this._setStatus('connecting');
    const net = new HostNet(this.peerId);
    this.net = net;
    net.on('status', (s) => this._setStatus(s));
    net.on('request', (row) => this._onRequest(row));
    net.start({ name: this.state.name, pub: L.publicState(this.state, Date.now(), 'guest') });
    // Gosti koji se dugo nisu javili prestaju da se broje.
    clearInterval(this._peopleTimer);
    this._peopleTimer = setInterval(() => this.onPeople(), 30000);
    return Promise.resolve();
  }

  _setStatus(s) {
    this.netStatus = s;
    this.onStatus(s);
  }

  retryNet() {
    if (this.net) this.net.retryNow();
  }

  revive() {
    if (this.net) this.net.revive();
  }

  /** Kraj nastupa: poruka svima, uništi peer, arhiviraj listu. Kodovi ostaju. */
  async end() {
    if (this.net) {
      await this.net.stop();
      this.net = null;
    }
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
    const pub = L.publicState(this.state, now, 'guest');
    if (this.net) this.net.publish({ name: this.state.name, pub });
    this._postDemoTv();
  }

  _postDemoTv() {
    if (!this.bc || !this.state.active) return;
    const s = L.publicState(this.state, Date.now(), 'tv');
    this.bc.postMessage({ t: 'state', seq: ++this._seq, s, pid: this.netStatus === 'live' ? this.peerId : null });
  }

  // ---- zahtevi gostiju (redovi iz tabele requests) -------------------------

  _onRequest(row) {
    const now = Date.now();
    const uid = typeof row.guest === 'string' ? row.guest : '';
    const body = row.body && typeof row.body === 'object' ? row.body : null;
    if (!uid || !body) {
      this.net.answer(row.id, { ok: false, msg: L.MSG.badInput });
      return;
    }
    let meta = this.metas.get(uid);
    if (!meta) {
      meta = { role: 'guest', table: null, lastSeen: 0, rate: [] };
      this.metas.set(uid, meta);
    }
    const table = Number.isInteger(row.tbl) && row.tbl >= 1 && row.tbl <= L.LIMITS.MAX_TABLE ? row.tbl : null;
    const wasHere = now - meta.lastSeen < NET.peopleWindow;
    meta.lastSeen = now;
    meta.table = table;
    // Ograničenje brzine po uređaju (baza ima i svoje, grublje).
    if (!L.allowRate(meta.rate, now, L.LIMITS.MSG_RATE_MAX, L.LIMITS.MSG_RATE_WINDOW_MS)) {
      this.net.answer(row.id, { ok: false, msg: 'Previše zahteva. Sačekaj par sekundi.' });
      return;
    }

    if (body.t === 'hello') {
      const msg = L.validateGuestMessage(Object.assign({}, body, body.role === 'guest' ? { gid: uid, table } : {}), null);
      if (!msg) {
        this.net.answer(row.id, { ok: false, msg: L.MSG.badInput });
        return;
      }
      meta.role = msg.role;
      if (msg.role === 'guest') {
        const isNew = !this.state.guests[uid];
        L.registerGuest(this.state, uid, now);
        if (isNew) this._changed();
        this.net.answer(row.id, { ok: true, me: L.personalState(this.state, uid, now) });
      } else {
        this.net.answer(row.id, { ok: true });
      }
      if (!wasHere) this.onPeople();
      return;
    }
    if (meta.role !== 'guest') {
      this.net.answer(row.id, { ok: false, msg: L.MSG.badInput }); // TV je read-only
      return;
    }
    const msg = L.validateGuestMessage(Object.assign({}, body, { rid: `r${row.id}` }), 'guest');
    if (!msg) {
      this.net.answer(row.id, { ok: false, msg: L.MSG.badInput });
      return;
    }
    if (!wasHere) this.onPeople();
    const res = L.applyGuestRequest(this.state, this.codes, { gid: uid, table }, msg, now);
    if (res.changed) this._changed({ codes: !!res.codesChanged });
    this.net.answer(row.id, { ok: !!res.ok, msg: res.msg || '', me: L.personalState(this.state, uid, now) });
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
