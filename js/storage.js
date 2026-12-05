// js/storage.js — bezbedan rad sa localStorage-om.
// Ako je localStorage pun ili blokiran (npr. Safari privatni režim), aplikacija radi
// dalje iz memorije, a `onProblem` javlja da treba prikazati upozorenje.

export function createStore({ memoryOnly = false, onProblem } = {}) {
  const mem = new Map();
  let ls = null;
  let ok = !memoryOnly;

  if (!memoryOnly) {
    try {
      ls = window.localStorage;
      const probe = '__djz_probe__';
      ls.setItem(probe, '1');
      ls.removeItem(probe);
    } catch (e) {
      ls = null;
      ok = false;
    }
  }

  function fail() {
    if (ok) {
      ok = false;
      if (onProblem) onProblem();
    }
  }

  const store = {
    get ok() {
      return ok;
    },
    get(key, fallback = null) {
      if (mem.has(key)) return mem.get(key);
      if (!ls) return fallback;
      try {
        const raw = ls.getItem(key);
        if (raw == null) return fallback;
        const v = JSON.parse(raw);
        mem.set(key, v);
        return v;
      } catch (e) {
        return fallback;
      }
    },
    set(key, value) {
      mem.set(key, value);
      if (!ls) return false;
      try {
        ls.setItem(key, JSON.stringify(value));
        return true;
      } catch (e) {
        fail();
        return false;
      }
    },
    remove(key) {
      mem.delete(key);
      if (!ls) return;
      try {
        ls.removeItem(key);
      } catch (e) {
        /* ignoriši */
      }
    },
  };

  if (!ok && !memoryOnly && onProblem) setTimeout(onProblem, 0);
  return store;
}

/** Nasumičan ID gosta: crypto.randomUUID, uz rezervne varijante za stare browsere. */
export function randomId() {
  try {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
  } catch (e) {
    /* nastavi */
  }
  const bytes = new Uint8Array(16);
  if (window.crypto && window.crypto.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Ceo nasumičan broj u [0, n), kriptografski kad je moguće (bez pristrasnosti). */
export function randInt(n) {
  if (window.crypto && window.crypto.getRandomValues) {
    const buf = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / n) * n;
    for (;;) {
      window.crypto.getRandomValues(buf);
      if (buf[0] < limit) return buf[0] % n;
    }
  }
  return Math.floor(Math.random() * n);
}
