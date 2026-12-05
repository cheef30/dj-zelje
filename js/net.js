// js/net.js — PeerJS omotač: povezivanje, ponovno povezivanje, poruke.
// Host (DJ) je jedini izvor istine. Klijenti (gosti, TV) samo šalju zahteve i primaju stanje.
import { LIBS, PEER_OPTIONS, NET } from './config.js';
import { loadLib } from './loader.js';

export function loadPeer() {
  return loadLib(LIBS.peerjs);
}

// PeerJS menja objekat sa opcijama, zato svaki put pravimo svežu kopiju.
function peerOptions() {
  return JSON.parse(JSON.stringify(PEER_OPTIONS));
}

const SIGNAL_ERRORS = ['network', 'server-error', 'socket-error', 'socket-closed', 'ssl-unavailable'];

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

function randomPeerSuffix() {
  const a = 'abcdefghijkmnpqrstuvwxyz23456789';
  const buf = new Uint8Array(16);
  if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(buf);
  else for (let i = 0; i < buf.length; i++) buf[i] = Math.floor(Math.random() * 256);
  let s = '';
  for (const b of buf) s += a[b % a.length];
  return s;
}

function safeClose(conn) {
  try {
    if (conn) conn.close();
  } catch (e) {
    /* veza je već zatvorena */
  }
}

// ---------------------------------------------------------------------------
// HOST (DJ panel)
// Statusi: idle | connecting | live | reconnecting | id-busy | id-taken | server-down | unsupported | error
// ---------------------------------------------------------------------------

export class HostNet extends Emitter {
  constructor(peerId) {
    super();
    this.peerId = peerId;
    this.peer = null;
    this.conns = new Set();
    this.stopped = true;
    this.status = 'idle';
    this._retryTimer = null;
    this._idTakenSince = 0;
    this._serverAttempt = 0;
    this._hbTimer = null;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this._idTakenSince = 0;
    this._serverAttempt = 0;
    this._create();
    this._hbTimer = setInterval(() => this._heartbeat(), 1000);
  }

  /** Ručni ponovni pokušaj (npr. posle „ID je zauzet” duže od 60 s). */
  retryNow() {
    if (this.stopped) return;
    this._idTakenSince = 0;
    this._serverAttempt = 0;
    this._create();
  }

  /** Poziva se kad se tab vrati u fokus ili se vrati internet. */
  revive() {
    if (this.stopped) return;
    const p = this.peer;
    if (!p || p.destroyed) {
      this._create();
    } else if (p.disconnected) {
      clearTimeout(this._retryTimer);
      this._retryTimer = null;
      try {
        p.reconnect();
      } catch (e) {
        this._create();
      }
    }
  }

  _setStatus(s) {
    if (this.status === s) return;
    this.status = s;
    this.emit('status', s);
  }

  _create() {
    clearTimeout(this._retryTimer);
    this._retryTimer = null;
    const old = this.peer;
    this.peer = null;
    if (old && !old.destroyed) {
      try {
        old.destroy();
      } catch (e) {
        /* ignoriši */
      }
    }
    if (this._idTakenSince) this._setStatus('id-busy');
    else if (this._serverAttempt) this._setStatus('server-down');
    else this._setStatus('connecting');

    let peer;
    try {
      peer = new window.Peer(this.peerId, peerOptions());
    } catch (e) {
      this._setStatus('unsupported');
      return;
    }
    this.peer = peer;
    // Čuvar: ako se server ne javi ni greškom ni uspehom, pokušaj ponovo.
    setTimeout(() => {
      if (peer === this.peer && !this.stopped && !peer.open && !peer.destroyed && !peer.disconnected) {
        this._setStatus('server-down');
        this._scheduleRetry();
        try {
          peer.destroy();
        } catch (e) {
          /* ignoriši */
        }
      }
    }, 20000);
    peer.on('open', () => {
      if (peer !== this.peer) return;
      this._idTakenSince = 0;
      this._serverAttempt = 0;
      this._setStatus('live');
    });
    peer.on('connection', (conn) => {
      if (peer !== this.peer || this.stopped) {
        safeClose(conn);
        return;
      }
      this._setupConn(conn);
    });
    peer.on('disconnected', () => {
      if (peer !== this.peer || this.stopped || peer.destroyed) return;
      // Signalni server je pukao; postojeće veze sa gostima i dalje rade.
      if (this.status === 'live') this._setStatus('reconnecting');
      this._scheduleRetry();
    });
    peer.on('error', (err) => this._onError(peer, err));
  }

  _onError(peer, err) {
    if (peer !== this.peer || this.stopped) return;
    const type = err && err.type;
    if (type === 'unavailable-id') {
      // Posle osvežavanja stari peer još nije oslobođen. ID se NE menja (odštampani QR kodovi).
      if (!this._idTakenSince) this._idTakenSince = Date.now();
      if (Date.now() - this._idTakenSince >= NET.idTakenMax) {
        this._setStatus('id-taken');
        clearTimeout(this._retryTimer);
        this._retryTimer = null;
        return;
      }
      this._setStatus('id-busy');
      this._retry(NET.idTakenRetry);
      return;
    }
    if (type === 'browser-incompatible') {
      this._setStatus('unsupported');
      return;
    }
    if (type === 'invalid-id' || type === 'invalid-key') {
      this._setStatus('error');
      return;
    }
    if (SIGNAL_ERRORS.indexOf(type) !== -1) {
      if (this.status !== 'reconnecting') this._setStatus('server-down');
      this._scheduleRetry();
    }
    // Ostale greške (peer-unavailable, webrtc…) odnose se na pojedinačne veze.
  }

  _scheduleRetry() {
    if (this._retryTimer) return;
    const list = NET.serverBackoff;
    const delay = list[Math.min(this._serverAttempt, list.length - 1)];
    this._serverAttempt += 1;
    this._retry(delay);
  }

  _retry(delay) {
    clearTimeout(this._retryTimer);
    this._retryTimer = setTimeout(() => {
      this._retryTimer = null;
      if (this.stopped) return;
      const p = this.peer;
      if (p && !p.destroyed && p.disconnected) {
        try {
          p.reconnect();
          return;
        } catch (e) {
          /* napravi novi ispod */
        }
      }
      if (p && !p.destroyed && p.open) return;
      this._create();
    }, delay);
  }

  _setupConn(conn) {
    const now = Date.now();
    const meta = { conn, role: null, gid: null, table: null, hello: false, lastSeen: now, lastSent: now, openedAt: now, rate: [] };
    const drop = () => {
      if (this.conns.delete(meta)) this.emit('connclose', meta);
    };
    conn.on('open', () => {
      if (this.stopped) {
        safeClose(conn);
        return;
      }
      meta.openedAt = Date.now();
      meta.lastSeen = meta.openedAt;
      this.conns.add(meta);
      this.emit('conn', meta);
    });
    conn.on('data', (data) => {
      if (!this.conns.has(meta)) return;
      meta.lastSeen = Date.now();
      this.emit('message', meta, data);
    });
    conn.on('close', drop);
    conn.on('error', () => {
      safeClose(conn);
      drop();
    });
  }

  send(meta, obj) {
    const c = meta.conn;
    if (!c || !c.open) return false;
    try {
      c.send(obj);
      meta.lastSent = Date.now();
      return true;
    } catch (e) {
      return false;
    }
  }

  close(meta) {
    safeClose(meta.conn);
    if (this.conns.delete(meta)) this.emit('connclose', meta);
  }

  _heartbeat() {
    const now = Date.now();
    for (const meta of Array.from(this.conns)) {
      if (!meta.hello && now - meta.openedAt > NET.helloTimeout) {
        this.close(meta);
      } else if (now - meta.lastSeen > NET.hostSilenceLimit) {
        this.close(meta);
      } else if (now - meta.lastSent >= NET.hostHeartbeat) {
        this.send(meta, { t: 'hb' });
      }
    }
  }

  /** Kraj nastupa: javi svima, pa uništi peer. */
  stop() {
    return new Promise((resolve) => {
      if (this.stopped) {
        resolve();
        return;
      }
      for (const meta of this.conns) this.send(meta, { t: 'session_ended' });
      this.stopped = true;
      clearTimeout(this._retryTimer);
      this._retryTimer = null;
      clearInterval(this._hbTimer);
      setTimeout(() => {
        for (const meta of Array.from(this.conns)) safeClose(meta.conn);
        this.conns.clear();
        if (this.peer && !this.peer.destroyed) {
          try {
            this.peer.destroy();
          } catch (e) {
            /* ignoriši */
          }
        }
        this.peer = null;
        this._setStatus('idle');
        resolve();
      }, 400);
    });
  }
}

// ---------------------------------------------------------------------------
// KLIJENT (gost ili TV)
// Statusi: connecting | connected | reconnecting | not-live | unreachable | server-down | unsupported
// ---------------------------------------------------------------------------

export class ClientNet extends Emitter {
  /**
   * @param {object} o
   * @param {string} o.hostId   peer ID DJ-a
   * @param {() => object} o.hello  poruka pozdrava (šalje se posle svakog povezivanja)
   * @param {number[]} o.backoff  pauze između pokušaja
   */
  constructor({ hostId, hello, backoff }) {
    super();
    this.hostId = hostId;
    this.hello = hello;
    this.backoff = backoff || NET.guestBackoff;
    this.peer = null;
    this.conn = null;
    this.connected = false;
    this.stopped = true;
    this.status = 'connecting';
    this._attempt = 0;
    this._serverAttempt = 0;
    this._timer = null;
    this._connTimer = null;
    this._tickTimer = null;
    this.lastRx = 0;
    this.lastTx = 0;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this._setStatus('connecting');
    this._ensurePeer();
    this._tickTimer = setInterval(() => this._tick(), 1000);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this._timer);
    clearTimeout(this._peerTimer);
    clearTimeout(this._connTimer);
    clearInterval(this._tickTimer);
    this._closeConn();
    if (this.peer && !this.peer.destroyed) {
      try {
        this.peer.destroy();
      } catch (e) {
        /* ignoriši */
      }
    }
  }

  /** Odmah pokušaj ponovo (povratak taba u fokus, povratak interneta). */
  wake() {
    if (this.stopped || this.connected) return;
    this._attempt = 0;
    this._serverAttempt = 0;
    clearTimeout(this._timer);
    this._timer = null;
    this._reconnect();
  }

  send(obj) {
    if (!this.connected || !this.conn || !this.conn.open) return false;
    try {
      this.conn.send(obj);
      this.lastTx = Date.now();
      return true;
    } catch (e) {
      return false;
    }
  }

  _setStatus(s) {
    if (this.status === s) return;
    this.status = s;
    this.emit('status', s);
  }

  _later(delay, fn) {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this._timer = null;
      if (!this.stopped) fn();
    }, delay);
  }

  /** Čuvar: ako signalni server za 15 s ne odgovori ni uspehom ni greškom, kreni ispočetka. */
  _watchPeer(peer) {
    clearTimeout(this._peerTimer);
    this._peerTimer = setTimeout(() => {
      if (peer !== this.peer || this.stopped || this.connected || peer.open) return;
      this._setStatus('server-down');
      this._newPeer();
    }, NET.connectTimeout);
  }

  _ensurePeer() {
    const p = this.peer;
    if (p && !p.destroyed) {
      if (p.disconnected) {
        try {
          p.reconnect();
          this._watchPeer(p);
        } catch (e) {
          this._newPeer();
        }
      } else if (p.open) {
        this._connect();
      }
      // inače: peer se još povezuje, `open` će pozvati _connect
      return;
    }
    this._newPeer();
  }

  _newPeer() {
    const old = this.peer;
    if (old && !old.destroyed) {
      try {
        old.destroy();
      } catch (e) {
        /* ignoriši */
      }
    }
    let peer;
    try {
      peer = new window.Peer(`djzc-${randomPeerSuffix()}`, peerOptions());
    } catch (e) {
      this._setStatus('unsupported');
      return;
    }
    this.peer = peer;
    this._watchPeer(peer);
    peer.on('open', () => {
      if (peer !== this.peer || this.stopped) return;
      this._serverAttempt = 0;
      if (!this.connected) this._connect();
    });
    peer.on('disconnected', () => {
      if (peer !== this.peer || this.stopped || peer.destroyed) return;
      // Veza sa signalnim serverom je pukla. Ako je data veza sa DJ-em živa, radimo dalje
      // i tiho obnavljamo signalizaciju u pozadini.
      setTimeout(() => {
        if (peer === this.peer && !peer.destroyed && peer.disconnected && !this.stopped) {
          try {
            peer.reconnect();
          } catch (e) {
            /* sledeći pokušaj kroz _reconnect */
          }
        }
      }, 3000);
    });
    peer.on('error', (err) => this._onPeerError(peer, err));
  }

  _onPeerError(peer, err) {
    if (peer !== this.peer || this.stopped) return;
    const type = err && err.type;
    if (type === 'peer-unavailable') {
      if (this.connected) return;
      this._closeConn();
      // Upravo smo izgubili vezu (npr. DJ je osvežio stranicu): nastavi brze pokušaje do 60 s.
      if (this._lostAt && Date.now() - this._lostAt < NET.idTakenMax) {
        this._setStatus('reconnecting');
        this._scheduleReconnect();
        return;
      }
      // DJ nije na mreži (ne nastupa, ili je obrisao podatke pa je stari QR nevažeći).
      this._lostAt = 0;
      this._attempt = 0;
      this._setStatus('not-live');
      this._later(NET.notLiveRetry, () => this._reconnect());
      return;
    }
    if (type === 'browser-incompatible') {
      this._setStatus('unsupported');
      return;
    }
    if (type === 'unavailable-id') {
      // Naš nasumični ID je zauzet (praktično nemoguće) — napravi novi.
      this._later(500, () => this._newPeer());
      return;
    }
    if (SIGNAL_ERRORS.indexOf(type) !== -1) {
      if (this.connected) return; // data veza i dalje radi
      this._closeConn();
      this._setStatus('server-down');
      const list = NET.serverBackoff;
      const delay = list[Math.min(this._serverAttempt, list.length - 1)];
      this._serverAttempt += 1;
      this._later(delay, () => this._reconnect());
    }
  }

  _connect() {
    if (this.stopped || !this.peer || !this.peer.open) return;
    this._closeConn();
    let conn;
    try {
      conn = this.peer.connect(this.hostId, { reliable: true });
    } catch (e) {
      this._scheduleReconnect();
      return;
    }
    if (!conn) {
      this._scheduleReconnect();
      return;
    }
    this.conn = conn;
    clearTimeout(this._connTimer);
    this._connTimer = setTimeout(() => {
      if (conn !== this.conn || this.connected) return;
      // 15 s bez uspeha: verovatno mreža blokira WebRTC.
      this._closeConn();
      this._setStatus('unreachable');
      this._scheduleReconnect();
    }, NET.connectTimeout);

    conn.on('open', () => {
      if (conn !== this.conn) return;
      clearTimeout(this._connTimer);
      this.connected = true;
      this._attempt = 0;
      this._lostAt = 0;
      this.lastRx = Date.now();
      this._setStatus('connected');
      this.send(this.hello());
      this.emit('open');
    });
    conn.on('data', (data) => {
      if (conn !== this.conn) return;
      this.lastRx = Date.now();
      if (data && data.t === 'session_ended') {
        this._lostAt = 0;
        this._closeConn();
        this._setStatus('not-live');
        this.emit('ended');
        this._later(NET.notLiveRetry, () => this._reconnect());
        return;
      }
      this.emit('message', data);
    });
    const lost = () => {
      if (conn !== this.conn) return;
      this._lost();
    };
    conn.on('close', lost);
    conn.on('error', lost);
  }

  _lost() {
    if (this.stopped) return;
    const was = this.connected;
    this._closeConn();
    if (was) {
      this._lostAt = Date.now();
      this._setStatus('reconnecting');
      this.emit('lost');
    }
    this._scheduleReconnect();
  }

  _scheduleReconnect() {
    const list = this.backoff;
    const delay = list[Math.min(this._attempt, list.length - 1)];
    this._attempt += 1;
    this._later(delay, () => this._reconnect());
  }

  _reconnect() {
    if (this.stopped) return;
    const p = this.peer;
    if (p && !p.destroyed && p.open) this._connect();
    else this._ensurePeer();
  }

  _closeConn() {
    clearTimeout(this._connTimer);
    const c = this.conn;
    this.conn = null;
    this.connected = false;
    safeClose(c);
  }

  _tick() {
    if (!this.connected) return;
    const now = Date.now();
    if (now - this.lastRx > NET.clientSilenceLimit) {
      // Ništa od DJ-a 15 s (npr. DJ-u se ugasio tab): smatraj vezu prekinutom.
      this._lost();
      return;
    }
    if (now - this.lastTx >= NET.clientPing) this.send({ t: 'ping' });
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
      this._setStatus('unsupported');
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
