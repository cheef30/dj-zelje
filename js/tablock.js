// js/tablock.js — sprečava dva otvorena DJ panela u istom browseru (BroadcastChannel).
// Stariji tab ostaje glavni; noviji dobija poruku i ne pokreće ništa.

export function acquireTabLock(name) {
  return new Promise((resolve) => {
    if (!('BroadcastChannel' in window)) {
      resolve({ ok: true, supported: false });
      return;
    }
    const bc = new BroadcastChannel(name);
    const myId = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const born = (window.performance && performance.timeOrigin) || Date.now();
    let blocked = false;
    let decided = false;

    const olderThanMe = (d) => d.born < born || (d.born === born && d.id < myId);

    bc.onmessage = (e) => {
      const d = e.data;
      if (!d || typeof d !== 'object' || d.id === myId) return;
      if (d.t === 'who') {
        // Odgovaramo samo ako nismo i sami blokirani.
        if (!blocked) bc.postMessage({ t: 'here', id: myId, born });
      } else if (d.t === 'here' && !decided && olderThanMe(d)) {
        blocked = true;
      }
    };
    bc.postMessage({ t: 'who', id: myId, born });
    setTimeout(() => {
      decided = true;
      if (blocked) {
        bc.close();
        resolve({ ok: false, supported: true });
      } else {
        resolve({ ok: true, supported: true, channel: bc });
      }
    }, 500);
  });
}
