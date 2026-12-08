// js/net.js — veza preko Supabase-a (baza + Realtime).
//
// DJ panel (host) je jedini izvor istine:
//  * javno stanje upisuje u sessions.pub, a gosti i TV ga primaju preko Realtime-a;
//  * zahteve gostiju čita iz tabele requests i odgovara upisom u requests.res;
//  * na kanalu „djz:<id>” objavljuje prisustvo, da gosti znaju da je panel otvoren.
// Identitet svakog uređaja je anonimni Supabase korisnik (auth.uid()), pa gost ne može
// da se predstavi kao neko drugi. Pravila pristupa su u supabase/migrations.
import { LIBS, SUPABASE, NET } from './config.js';
import { loadLib } from './loader.js';

class Emitter {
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
// Klijent i anonimna prijava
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

let cloud = null;

/** Učitava biblioteku, pravi klijenta i prijavljuje uređaj (anonimno). Vraća { sb, uid }. */
export function connectCloud() {
  if (cloud) return cloud;
  cloud = (async () => {
    let lib;
    try {
      lib = await loadLib(LIBS.supabase);
    } catch (e) {
      throw cloudError('lib', e.message);
    }
    const sb = lib.createClient(SUPABASE.url, SUPABASE.key, {
      auth: { storage: authStorage(), storageKey: 'djz-auth', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
      realtime: { params: { eventsPerSecond: 20 } },
    });
    let session = null;
    try {
      const r = await sb.auth.getSession();
      session = r.data && r.data.session;
    } catch (e) {
      session = null;
    }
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

/** Rastući broj za redosled stanja; ne vraća se unazad ni posle osvežavanja stranice. */
function nextSeq(prev) {
  return Math.max(Date.now(), (prev || 0) + 1);
}

// ---------------------------------------------------------------------------
// HOST (DJ panel)
// Statusi: idle | connecting | live | reconnecting | id-taken | server-down | lib-error
// Događaji: status(s), request(row)
// ---------------------------------------------------------------------------

export class HostNet extends Emitter {
  constructor(sessionId) {
    super();
    this.sessionId = sessionId;
    this.sb = null;
    this.uid = null;
    this.ch = null;
    this.stopped = true;
    this.status = 'idle';
    this._latest = {};
    this._seq = 0;
    this._seen = new Set();
    this._attempt = 0;
    this._retryTimer = null;
    this._publishing = false;
    this._dirty = false;
    this._pubFails = 0;
  }

  /** `fields` = { name, pub } za prvi upis. */
  start(fields) {
    if (!this.stopped) return;
    this.stopped = false;
    this._attempt = 0;
    Object.assign(this._latest, fields);
    this._boot();
  }

  retryNow() {
    if (this.stopped) return;
    this._attempt = 0;
    this._boot();
  }

  /** Povratak taba u fokus ili povratak interneta. */
  revive() {
    if (this.stopped || this.status === 'id-taken') return;
    if (!this.sb || this.status === 'server-down' || this.status === 'connecting') {
      this._boot();
      return;
    }
    if (!this.ch || this.ch.state !== 'joined') this._subscribe();
    else this._backlog();
    this._dirty = true;
    this._publish();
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
    clearTimeout(this._retryTimer);
    this._retryTimer = null;
    if (this.status !== 'reconnecting' && this.status !== 'server-down') this._setStatus('connecting');
    let c;
    try {
      c = await connectCloud();
    } catch (e) {
      if (this.stopped) return;
      if (e.kind === 'lib') {
        this._setStatus('lib-error');
        return;
      }
      this._setStatus('server-down');
      this._retry(() => this._boot());
      return;
    }
    if (this.stopped) return;
    this.sb = c.sb;
    this.uid = c.uid;
    this._seq = nextSeq(this._seq);
    const row = Object.assign({}, this._latest, { id: this.sessionId, active: true, seq: this._seq });
    const { error } = await this.sb.from('sessions').upsert(row, { onConflict: 'id' });
    if (this.stopped) return;
    if (error) {
      if (error.code === '42501') {
        // Nastup sa ovim imenom pripada drugom uređaju/pregledaču.
        this._setStatus('id-taken');
        return;
      }
      this._setStatus('server-down');
      this._retry(() => this._boot());
      return;
    }
    this._attempt = 0;
    this._subscribe();
  }

  _subscribe() {
    if (this.ch) {
      this.sb.removeChannel(this.ch);
      this.ch = null;
    }
    const ch = this.sb.channel(`djz:${this.sessionId}`, { config: { private: true, presence: { key: 'dj' } } });
    this.ch = ch;
    ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'requests', filter: `session_id=eq.${this.sessionId}` },
      (p) => this._onRow(p.new));
    ch.subscribe((s) => {
      if (ch !== this.ch || this.stopped) return;
      if (s === 'SUBSCRIBED') {
        this._attempt = 0;
        ch.track({ r: 'h' }).catch(() => {});
        this._setStatus('live');
        this._backlog();
        if (this._dirty) this._publish();
      } else if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') {
        // Biblioteka sama ponovo ulazi u kanal.
        if (this.status === 'live') this._setStatus('reconnecting');
      } else if (s === 'CLOSED') {
        if (this.status === 'live') this._setStatus('reconnecting');
        this._retry(() => this._subscribe());
      }
    });
  }

  /** Zahtevi stigli dok veza nije radila (npr. dok se stranica osvežavala). */
  async _backlog() {
    if (!this.sb) return;
    const since = new Date(Date.now() - NET.backlogWindow).toISOString();
    const { data, error } = await this.sb.from('requests')
      .select('id, guest, tbl, body, res, created_at')
      .eq('session_id', this.sessionId)
      .is('res', null)
      .gt('created_at', since)
      .order('id')
      .limit(200);
    if (error || !Array.isArray(data)) return;
    for (const row of data) this._onRow(row);
  }

  _onRow(row) {
    if (!row || this.stopped || row.res || this._seen.has(row.id)) return;
    this._seen.add(row.id);
    if (this._seen.size > 4000) this._seen = new Set(Array.from(this._seen).slice(-1000));
    this.emit('request', row);
  }

  /** Odgovor gostu (upisuje se u njegov red; gost ga prima preko Realtime-a). */
  answer(id, res) {
    if (!this.sb) return;
    const go = (left) => {
      this.sb.from('requests').update({ res }).eq('id', id).then(({ error }) => {
        if (error && left > 0) setTimeout(() => go(left - 1), 1500);
      }, () => {
        if (left > 0) setTimeout(() => go(left - 1), 1500);
      });
    };
    go(2);
  }

  /** Objavi javno stanje (spaja se sa prethodnim; šalje se samo najnovije). */
  publish(fields) {
    Object.assign(this._latest, fields);
    this._dirty = true;
    this._publish();
  }

  _publish() {
    if (this.stopped || !this.sb || this.status === 'id-taken' || this._publishing || !this._dirty) return;
    this._publishing = true;
    this._dirty = false;
    this._seq = nextSeq(this._seq);
    const row = Object.assign({}, this._latest, { active: true, seq: this._seq });
    this.sb.from('sessions').update(row).eq('id', this.sessionId).then(({ error }) => {
      this._publishing = false;
      if (this.stopped) return;
      if (error) {
        this._dirty = true;
        this._pubFails += 1;
        if (this._pubFails >= 2 && this.status === 'live') this._setStatus('reconnecting');
        setTimeout(() => this._publish(), 2000);
        return;
      }
      this._pubFails = 0;
      if (this.status === 'reconnecting' && this.ch && this.ch.state === 'joined') this._setStatus('live');
      this._publish();
    }, () => {
      this._publishing = false;
      this._dirty = true;
      setTimeout(() => this._publish(), 2000);
    });
  }

  /** Kraj nastupa: gosti i TV vide da DJ ne nastupa. */
  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this._retryTimer);
    this._retryTimer = null;
    if (this.sb) {
      this._seq = nextSeq(this._seq);
      try {
        await this.sb.from('sessions').update({ active: false, pub: null, seq: this._seq }).eq('id', this.sessionId);
      } catch (e) {
        /* gosti će videti da DJ nije na vezi */
      }
      if (this.ch) {
        try {
          await this.ch.untrack();
        } catch (e) {
          /* ignoriši */
        }
        this.sb.removeChannel(this.ch);
        this.ch = null;
      }
    }
    this._setStatus('idle');
  }
}

// ---------------------------------------------------------------------------
// KLIJENT (gost ili TV)
// Statusi: connecting | connected | reconnecting | dj-away | not-live | server-down
// Događaji: status(s), open, ended, message({t:'state'|'res'|'me', …}), libError(err)
// ---------------------------------------------------------------------------

export class ClientNet extends Emitter {
  /**
   * @param {object} o
   * @param {string} o.hostId   ID nastupa
   * @param {'guest'|'tv'} o.role
   * @param {() => (number|null)} [o.table]  sto gosta (šalje se uz svaki zahtev)
   */
  constructor({ hostId, role, table }) {
    super();
    this.sessionId = hostId;
    this.role = role;
    this.table = table || (() => null);
    this.sb = null;
    this.uid = null;
    this.ch = null;
    this.stopped = true;
    this.status = 'connecting';
    this.connected = false;
    this.session = undefined; // undefined = još nije pročitano, null = ne postoji
    this.hostHere = false;
    this._joined = false;
    this._grace = false;
    this._lastSeq = 0;
    this._attempt = 0;
    this._row2rid = new Map();
    this._early = new Map();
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
    clearTimeout(this._graceTimer);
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
    this._subscribe();
    this._fetch();
  }

  async _fetch() {
    if (!this.sb) return;
    const { data, error } = await this.sb.from('sessions')
      .select('id, name, active, pub, seq')
      .eq('id', this.sessionId)
      .maybeSingle();
    if (this.stopped) return;
    if (error) {
      if (this.session === undefined) {
        this._setStatus('server-down');
        this._retry(() => this._fetch());
      }
      return;
    }
    this._attempt = 0;
    this._applySession(data || null, true);
  }

  _applySession(row, fromFetch) {
    if (row && typeof row.seq === 'number' && row.seq < this._lastSeq) return; // stariji podatak
    const wasActive = !!(this.session && this.session.active);
    this.session = row;
    if (row && typeof row.seq === 'number') this._lastSeq = row.seq;
    if (row && row.active && row.pub && typeof row.pub === 'object') {
      this.emit('message', { t: 'state', seq: row.seq, s: row.pub });
    }
    if (wasActive && !(row && row.active) && !fromFetch) this.emit('ended');
    this._evaluate();
  }

  _subscribe() {
    if (this.ch) this.sb.removeChannel(this.ch);
    this._joined = false;
    this.hostHere = false;
    const ch = this.sb.channel(`djz:${this.sessionId}`, { config: { private: true } });
    this.ch = ch;
    ch.on('postgres_changes', { event: '*', schema: 'public', table: 'sessions', filter: `id=eq.${this.sessionId}` }, (p) => {
      if (ch !== this.ch) return;
      const row = p.new && p.new.id ? p.new : null;
      this._applySession(row, false);
    });
    if (this.role === 'guest') {
      ch.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'requests', filter: `guest=eq.${this.uid}` },
        (p) => this._onAnswer(p.new));
    }
    ch.on('presence', { event: 'sync' }, () => {
      if (ch !== this.ch) return;
      const st = ch.presenceState();
      const dj = st && st.dj && st.dj.length ? st.dj[st.dj.length - 1] : null;
      this.hostHere = !!dj;
      const ref = dj ? dj.presence_ref : null;
      // DJ je osvežio stranicu (nova veza): javi se ponovo da te DJ broji i pošalje lično stanje.
      const reopened = ref && this._hostRef && ref !== this._hostRef && this.connected;
      if (ref) this._hostRef = ref;
      this._evaluate();
      if (reopened) this.sendHello();
    });
    ch.subscribe((s) => {
      if (ch !== this.ch || this.stopped) return;
      if (s === 'SUBSCRIBED') {
        this._attempt = 0;
        this._joined = true;
        this._grace = true;
        clearTimeout(this._graceTimer);
        this._graceTimer = setTimeout(() => {
          this._grace = false;
          this._evaluate();
        }, NET.hostGrace);
        if (this.session !== undefined) this._fetch(); // propuštene promene dok kanal nije radio
      } else if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') {
        this._joined = false;
        this.hostHere = false;
      } else if (s === 'CLOSED') {
        this._joined = false;
        this.hostHere = false;
        this._retry(() => this._subscribe());
      }
      this._evaluate();
    });
  }

  _evaluate() {
    if (this.stopped) return;
    let s;
    if (this.session === undefined) s = this.status === 'server-down' ? 'server-down' : 'connecting';
    else if (!this.session || !this.session.active) s = 'not-live';
    else if (this._offline || !this._joined) s = this._everConnected || this._offline ? 'reconnecting' : 'connecting';
    else if (!this.hostHere) s = this._grace ? 'connecting' : 'dj-away';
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
    this.send({ t: 'hello', role: this.role });
  }

  /** Zahtev DJ-u. Ako ima `rid`, odgovor stiže kao message {t:'res', rid, ok, msg}. */
  send(obj) {
    if (!this.sb || !this.session || !this.session.active) return false;
    const rid = obj.rid;
    const body = Object.assign({}, obj);
    delete body.rid;
    delete body.gid;
    delete body.table;
    const tbl = this.role === 'guest' ? this.table() : null;
    this.sb.from('requests')
      .insert({ session_id: this.sessionId, tbl: tbl || null, body })
      .select('id')
      .single()
      .then(({ data, error }) => {
        if (!rid) return;
        if (error || !data) {
          const busy = /previse zahteva/i.test((error && error.message) || '');
          this.emit('message', { t: 'res', rid, ok: false, msg: busy ? 'Previše zahteva. Sačekaj par sekundi.' : 'Slanje nije uspelo. Probaj ponovo.' });
          return;
        }
        this._row2rid.set(data.id, rid);
        const early = this._early.get(data.id);
        if (early) {
          this._early.delete(data.id);
          this._onAnswer(early);
        }
      }, () => {
        if (rid) this.emit('message', { t: 'res', rid, ok: false, msg: 'Slanje nije uspelo. Probaj ponovo.' });
      });
    this.lastTx = Date.now();
    return true;
  }

  _onAnswer(row) {
    if (!row || !row.res || typeof row.res !== 'object') return;
    const res = row.res;
    if (res.me && typeof res.me === 'object') this.emit('message', { t: 'me', me: res.me });
    if (row.body && row.body.t === 'hello') return;
    const rid = this._row2rid.get(row.id);
    if (rid === undefined) {
      // Odgovor je stigao pre nego što je upis vratio ID reda.
      this._early.set(row.id, row);
      if (this._early.size > 50) this._early.delete(this._early.keys().next().value);
      return;
    }
    this._row2rid.delete(row.id);
    this.emit('message', { t: 'res', rid, ok: !!res.ok, msg: typeof res.msg === 'string' ? res.msg : '' });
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
        if (this.status === 'connected') this._setStatus('dj-away');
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
