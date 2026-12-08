// js/net.js — veza sa serverom (Supabase: baza + Realtime).
//
// Server je sudija: sva pravila (limiti, cooldown, zabrane, psovke, kuponi) proverava baza,
// u RPC funkcijama (supabase/migrations). Klijenti:
//  * šalju zahteve preko RPC-a (gost: predlog, glas, kupon; DJ: akcije);
//  * javno stanje nastupa primaju preko privatnog Realtime kanala „s:<id nastupa>”,
//    koji šalje isključivo baza (najviše jednom u sekundi po nastupu).
// Identitet gosta je anonimni Supabase korisnik; DJ i administrator se prijavljuju mejlom.
import { LIBS, SUPABASE, NET } from './config.js';
import { loadLib } from './loader.js';

export class Emitter {
  constructor() {
    this._handlers = {};
  }
  on(ev, fn) {
    (this._handlers[ev] || (this._handlers[ev] = [])).push(fn);
    return this;
  }
  emit(ev, ...args) {
    const list = this._handlers[ev];
    if (!list) return;
    for (const fn of list.slice()) {
      try {
        fn(...args);
      } catch (e) {
        // Greška u jednom slušaocu ne sme da obori mrežni sloj.
        setTimeout(() => { throw e; }, 0);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Klijent i prijava
// ---------------------------------------------------------------------------

/** Čuvanje prijave: localStorage, a ako je blokiran, memorija (radi do zatvaranja taba). */
function authStorage() {
  const mem = new Map();
  let ls = null;
  try {
    ls = window.localStorage;
    ls.setItem('__djz_sb_probe__', '1');
    ls.removeItem('__djz_sb_probe__');
  } catch (e) {
    ls = null;
  }
  return {
    getItem(k) {
      if (mem.has(k)) return mem.get(k);
      try {
        return ls ? ls.getItem(k) : null;
      } catch (e) {
        return null;
      }
    },
    setItem(k, v) {
      mem.set(k, v);
      try {
        if (ls) ls.setItem(k, v);
      } catch (e) {
        /* memorija je dovoljna */
      }
    },
    removeItem(k) {
      mem.delete(k);
      try {
        if (ls) ls.removeItem(k);
      } catch (e) {
        /* ignoriši */
      }
    },
  };
}

function cloudError(kind, message) {
  const e = new Error(message);
  e.kind = kind;
  return e;
}

let client = null;

/**
 * Supabase klijent (jedan po stranici). `detectUrl` = obradi link za postavljanje lozinke.
 * Ne prijavljuje nikoga; za goste vidi connectCloud().
 */
export function getClient({ detectUrl = false } = {}) {
  if (client) return client;
  client = (async () => {
    let lib;
    try {
      lib = await loadLib(LIBS.supabase);
    } catch (e) {
      throw cloudError('lib', e.message);
    }
    const sb = lib.createClient(SUPABASE.url, SUPABASE.key, {
      auth: { storage: authStorage(), storageKey: 'djz-auth', persistSession: true, autoRefreshToken: true, detectSessionInUrl: detectUrl, flowType: 'implicit' },
      realtime: { params: { eventsPerSecond: 20 } },
    });
    // Realtime mora da zna novi token posle prijave i osvežavanja.
    sb.auth.onAuthStateChange((ev, session) => {
      if (session && session.access_token) sb.realtime.setAuth(session.access_token);
    });
    return sb;
  })();
  client.catch(() => {
    client = null;
  });
  return client;
}

export async function currentSession(sb) {
  try {
    const r = await sb.auth.getSession();
    return (r.data && r.data.session) || null;
  } catch (e) {
    return null;
  }
}

let cloud = null;

/** Gost i TV: klijent + prijava uređaja (anonimno, ako već nije prijavljen). Vraća { sb, uid }. */
export function connectCloud() {
  if (cloud) return cloud;
  cloud = (async () => {
    const sb = await getClient();
    let session = await currentSession(sb);
    if (!session) {
      const r = await sb.auth.signInAnonymously().catch((e) => ({ error: e }));
      if (r.error || !r.data || !r.data.session) throw cloudError('server', (r.error && r.error.message) || 'Prijava nije uspela.');
      session = r.data.session;
    }
    await sb.realtime.setAuth(session.access_token);
    return { sb, uid: session.user.id };
  })();
  cloud.catch(() => {
    cloud = null;
  });
  return cloud;
}

/** Samo biblioteka (za ranu proveru i jasnu grešku). */
export function loadCloudLib() {
  return loadLib(LIBS.supabase);
}

function backoff(list, attempt) {
  return list[Math.min(attempt, list.length - 1)];
}

/** RPC poziv koji ne baca izuzetak: { data, error }. */
export async function rpc(sb, fn, args) {
  try {
    const r = await sb.rpc(fn, args || {});
    return { data: r.data, error: r.error || null };
  } catch (e) {
    return { data: null, error: e };
  }
}

/** Kanal stanja jednog nastupa (privatan, samo prijem). */
function stateChannel(sb, sessionId, onState, onStatus) {
  const ch = sb.channel(`s:${sessionId}`, { config: { private: true } });
  ch.on('broadcast', { event: 'state' }, (msg) => {
    const p = msg && msg.payload;
    if (p && typeof p === 'object' && p.s && typeof p.s === 'object') onState(p);
  });
  ch.subscribe((s) => onStatus(s, ch));
  return ch;
}

// ---------------------------------------------------------------------------
// GOST i TV
// Statusi: connecting | connected | reconnecting | not-live | unavailable | server-down
// Događaji: status(s), open, ended, message({t:'state'|'res'|'me', …}), libError(err)
// ---------------------------------------------------------------------------

export class ClientNet extends Emitter {
  /**
   * @param {object} o
   * @param {string} o.sessionId   ID nastupa (uuid)
   * @param {'guest'|'tv'} o.role
   * @param {() => (number|null)} [o.table]  sto gosta (šalje se uz svaki zahtev)
   */
  constructor({ sessionId, role, table }) {
    super();
    this.sessionId = sessionId;
    this.role = role;
    this.table = table || (() => null);
    this.sb = null;
    this.uid = null;
    this.ch = null;
    this.stopped = true;
    this.status = 'connecting';
    this.connected = false;
    this.session = undefined; // undefined = još nije pročitano, null = ne postoji, inače { status, orgStatus }
    this._joined = false;
    this._lastSeq = 0;
    this._attempt = 0;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this._offline = navigator.onLine === false;
    window.addEventListener('offline', () => {
      this._offline = true;
      this._evaluate();
    });
    window.addEventListener('online', () => {
      this._offline = false;
      this.wake(true);
    });
    this._boot();
    this._helloTimer = setInterval(() => {
      if (this.connected && document.visibilityState !== 'hidden') this.sendHello();
    }, NET.helloEvery);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this._retryTimer);
    clearInterval(this._helloTimer);
    if (this.ch && this.sb) this.sb.removeChannel(this.ch);
    this.ch = null;
  }

  /** Povratak taba u fokus ili povratak interneta: proveri vezu i osveži stanje. */
  wake(force = false) {
    if (this.stopped) return;
    if (!this.sb) {
      this._attempt = 0;
      this._boot();
      return;
    }
    if (force || !this.ch || this.ch.state !== 'joined') this._subscribe();
    this._fetch();
  }

  _setStatus(s) {
    if (this.status === s) return;
    this.status = s;
    this.emit('status', s);
  }

  _retry(fn) {
    clearTimeout(this._retryTimer);
    const delay = backoff(NET.serverBackoff, this._attempt);
    this._attempt += 1;
    this._retryTimer = setTimeout(() => {
      this._retryTimer = null;
      if (!this.stopped) fn();
    }, delay);
  }

  async _boot() {
    let c;
    try {
      c = await connectCloud();
    } catch (e) {
      if (this.stopped) return;
      if (e.kind === 'lib') {
        this.emit('libError', e);
        return;
      }
      this._setStatus('server-down');
      this._retry(() => this._boot());
      return;
    }
    if (this.stopped) return;
    this.sb = c.sb;
    this.uid = c.uid;
    await this._fetch();
    if (this.session && this.session.status === 'live') this._subscribe();
  }

  async _fetch() {
    if (!this.sb) return;
    const { data, error } = await rpc(this.sb, 'session_pub', { p_session: this.sessionId });
    if (this.stopped) return;
    if (error) {
      if (this.session === undefined) {
        this._setStatus('server-down');
        this._retry(() => this._fetch().then(() => {
          if (this.session && this.session.status === 'live' && !this.ch) this._subscribe();
        }));
      }
      return;
    }
    this._attempt = 0;
    if (!data) {
      this._applySession(null, null, true);
      return;
    }
    this._applySession({ status: data.status, orgStatus: data.orgStatus, org: data.org }, { seq: data.seq, s: data.pub }, true);
  }

  _applySession(info, payload, fromFetch) {
    if (payload && typeof payload.seq === 'number' && payload.seq < this._lastSeq) return; // stariji podatak
    const wasLive = !!(this.session && this.session.status === 'live');
    this.session = info;
    if (payload && typeof payload.seq === 'number') this._lastSeq = payload.seq;
    const live = !!(info && info.status === 'live' && info.orgStatus === 'active');
    if (live && payload && payload.s && typeof payload.s === 'object') {
      this.emit('message', { t: 'state', seq: payload.seq, s: payload.s });
    }
    if (wasLive && !live && !fromFetch) this.emit('ended');
    this._evaluate();
  }

  _onBroadcast(p) {
    const on = p.s.on === 1;
    const info = Object.assign({}, this.session || {}, { status: on ? 'live' : 'ended' });
    if (!info.orgStatus) info.orgStatus = 'active';
    this._applySession(info, p, false);
  }

  _subscribe() {
    if (this.ch) this.sb.removeChannel(this.ch);
    this._joined = false;
    this.ch = stateChannel(this.sb, this.sessionId, (p) => this._onBroadcast(p), (s, ch) => {
      if (ch !== this.ch || this.stopped) return;
      if (s === 'SUBSCRIBED') {
        this._attempt = 0;
        this._joined = true;
        this._fetch(); // propuštene promene dok kanal nije radio
      } else if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') {
        this._joined = false;
        // Kanal odbijen (npr. nastup je u međuvremenu završen): proveri stanje.
        this._fetch();
      } else if (s === 'CLOSED') {
        this._joined = false;
        if (this.session && this.session.status === 'live') this._retry(() => this._subscribe());
      }
      this._evaluate();
    });
  }

  _evaluate() {
    if (this.stopped) return;
    let s;
    if (this.session === undefined) s = this.status === 'server-down' ? 'server-down' : 'connecting';
    else if (this.session && this.session.status === 'live' && this.session.orgStatus && this.session.orgStatus !== 'active') s = 'unavailable';
    else if (!this.session || this.session.status !== 'live') s = 'not-live';
    else if (this._offline || !this._joined) s = this._everConnected || this._offline ? 'reconnecting' : 'connecting';
    else s = 'connected';
    const was = this.connected;
    this.connected = s === 'connected';
    this._setStatus(s);
    if (this.connected && !was) {
      this._everConnected = true;
      this.sendHello();
      this.emit('open');
    }
  }

  sendHello() {
    if (!this.sb) return;
    rpc(this.sb, 'guest_hello', { p_session: this.sessionId, p_role: this.role, p_table: this.role === 'guest' ? this.table() || null : null })
      .then(({ data }) => {
        if (!data) return;
        if (data.me && typeof data.me === 'object') this.emit('message', { t: 'me', me: data.me });
        if (data.ended) this._fetch();
      });
  }

  /**
   * Zahtev gosta. Ako ima `rid`, odgovor stiže kao message {t:'res', rid, ok, msg}.
   * obj: {t:'propose', song} | {t:'vote', id, on} | {t:'boost', code, ded, id|song}
   */
  send(obj) {
    if (!this.sb || !this.session || this.session.status !== 'live' || this.role !== 'guest') return false;
    const rid = obj.rid;
    const tbl = this.table() || null;
    let call;
    if (obj.t === 'propose') call = rpc(this.sb, 'guest_propose', { p_session: this.sessionId, p_song: obj.song, p_table: tbl });
    else if (obj.t === 'vote') call = rpc(this.sb, 'guest_vote', { p_session: this.sessionId, p_item: obj.id, p_on: !!obj.on, p_table: tbl });
    else if (obj.t === 'boost') {
      call = rpc(this.sb, 'guest_redeem', {
        p_session: this.sessionId, p_code: obj.code, p_ded: obj.ded,
        p_item: obj.id || null, p_song: obj.song || null, p_table: tbl,
      });
    } else if (obj.t === 'hello') {
      this.sendHello();
      return true;
    } else return false;
    call.then(({ data, error }) => {
      if (error || !data || typeof data !== 'object') {
        if (rid) this.emit('message', { t: 'res', rid, ok: false, msg: 'Slanje nije uspelo. Probaj ponovo.' });
        return;
      }
      if (data.me && typeof data.me === 'object') this.emit('message', { t: 'me', me: data.me });
      if (rid) this.emit('message', { t: 'res', rid, ok: !!data.ok, msg: typeof data.msg === 'string' ? data.msg : '' });
      if (data.ended) this._fetch();
    });
    this.lastTx = Date.now();
    return true;
  }
}

// ---------------------------------------------------------------------------
// DJ panel (i pregled nastupa u adminu): stanje preko RPC-a, osvežavanje na svaku
// poruku sa kanala (najviše jednom u sekundi) i na 15 s (broj gostiju).
// Statusi: connecting | live | reconnecting | server-down | ended
// Događaji: status(s), state(dj_state)
// ---------------------------------------------------------------------------

export class DjNet extends Emitter {
  constructor(sb, sessionId) {
    super();
    this.sb = sb;
    this.sessionId = sessionId;
    this.status = 'connecting';
    this.stopped = false;
    this.ch = null;
    this._joined = false;
    this._lastFetch = 0;
    this._fetchTimer = null;
    this._attempt = 0;
  }

  start() {
    this._offline = navigator.onLine === false;
    this._onOffline = () => {
      this._offline = true;
      this._evaluate();
    };
    this._onOnline = () => {
      this._offline = false;
      this.revive();
    };
    window.addEventListener('offline', this._onOffline);
    window.addEventListener('online', this._onOnline);
    this._subscribe();
    this.refresh();
    this._poll = setInterval(() => this.refresh(), 15000);
  }

  stop() {
    this.stopped = true;
    clearInterval(this._poll);
    clearTimeout(this._fetchTimer);
    clearTimeout(this._retryTimer);
    window.removeEventListener('offline', this._onOffline);
    window.removeEventListener('online', this._onOnline);
    if (this.ch) this.sb.removeChannel(this.ch);
    this.ch = null;
  }

  revive() {
    if (this.stopped) return;
    if (!this.ch || this.ch.state !== 'joined') this._subscribe();
    this.refresh();
  }

  _setStatus(s) {
    if (this.status === s) return;
    this.status = s;
    this.emit('status', s);
  }

  _evaluate() {
    if (this.stopped) return;
    if (this._ended) return this._setStatus('ended');
    if (this._offline || this._fetchFailed) return this._setStatus(this._everLive ? 'reconnecting' : 'server-down');
    if (!this._joined || !this._hasState) return this._setStatus(this._everLive ? 'reconnecting' : 'connecting');
    this._everLive = true;
    this._setStatus('live');
  }

  _subscribe() {
    if (this.ch) this.sb.removeChannel(this.ch);
    this._joined = false;
    this.ch = stateChannel(this.sb, this.sessionId, () => this.refreshSoon(), (s, ch) => {
      if (ch !== this.ch || this.stopped) return;
      if (s === 'SUBSCRIBED') {
        this._joined = true;
        this.refresh();
      } else if (s === 'CLOSED') {
        this._joined = false;
        clearTimeout(this._retryTimer);
        this._retryTimer = setTimeout(() => this._subscribe(), backoff(NET.serverBackoff, this._attempt++));
      } else {
        this._joined = false;
      }
      this._evaluate();
    });
  }

  /** Osveži najviše jednom u sekundi (poruke sa kanala dolaze u naletima). */
  refreshSoon() {
    if (this._fetchTimer) return;
    const wait = Math.max(0, this._lastFetch + 1000 - Date.now());
    this._fetchTimer = setTimeout(() => {
      this._fetchTimer = null;
      this.refresh();
    }, wait);
  }

  async refresh() {
    if (this.stopped) return;
    this._lastFetch = Date.now();
    const { data, error } = await rpc(this.sb, 'dj_state', { p_session: this.sessionId });
    if (this.stopped) return;
    if (error || !data) {
      this._fetchFailed = true;
      this._evaluate();
      return;
    }
    this._fetchFailed = false;
    this.apply(data);
  }

  /** Novo stanje (iz refresh-a ili iz odgovora na akciju). */
  apply(state) {
    if (!state || typeof state !== 'object') return;
    if (this._state && typeof state.seq === 'number' && typeof this._state.seq === 'number' && state.seq < this._state.seq) return;
    this._state = state;
    this._hasState = true;
    this._ended = state.status === 'ended';
    this.emit('state', state);
    this._evaluate();
  }

  /** Akcija DJ-a. Vraća { ok, n } (stanje stiže i kroz događaj 'state'). */
  async action(name, args) {
    const { data, error } = await rpc(this.sb, 'dj_action', { p_session: this.sessionId, p_action: name, p_args: args || {} });
    if (error || !data) {
      this._fetchFailed = true;
      this._evaluate();
      return { ok: false, error: error ? error.message : 'Nema veze.' };
    }
    this._fetchFailed = false;
    if (data.state) this.apply(data.state);
    return { ok: !!data.ok, n: data.n || 0, msg: data.msg };
  }
}

// ---------------------------------------------------------------------------
// Demo: DJ panel → TV preko BroadcastChannel-a (bez mreže, isti uređaj).
// ---------------------------------------------------------------------------

export const DEMO_CHANNEL = 'djz-demo-tv';

export class DemoTvClient extends Emitter {
  constructor() {
    super();
    this.status = 'connecting';
    this.bc = null;
    this.lastRx = 0;
    this._timer = null;
  }

  start() {
    if (!('BroadcastChannel' in window)) {
      this.status = 'not-live';
      this.emit('status', 'not-live');
      return;
    }
    this.bc = new BroadcastChannel(DEMO_CHANNEL);
    this.bc.onmessage = (e) => {
      const d = e.data;
      if (!d || typeof d !== 'object') return;
      if (d.t === 'session_ended') {
        this._setStatus('not-live');
        return;
      }
      if (d.t !== 'state') return;
      this.lastRx = Date.now();
      this._setStatus('connected');
      this.emit('message', d);
    };
    const poll = () => {
      if (Date.now() - this.lastRx > 6000) {
        if (this.status === 'connected') this._setStatus('reconnecting');
        else if (this.lastRx === 0 && Date.now() - this._started > 4000) this._setStatus('not-live');
        this.bc.postMessage({ t: 'hello' });
      }
    };
    this._started = Date.now();
    this.bc.postMessage({ t: 'hello' });
    this._timer = setInterval(poll, 2000);
  }

  _setStatus(s) {
    if (this.status === s) return;
    this.status = s;
    this.emit('status', s);
  }

  wake() {
    if (this.bc) this.bc.postMessage({ t: 'hello' });
  }
}
