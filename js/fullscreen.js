// js/fullscreen.js — ceo ekran na prvi dodir.
// Pregledači ne dozvoljavaju da se stranica sama poveća, pa se to dešava na prvi dodir ili taster.
// Safari na iPhone-u ne podržava ceo ekran za stranice, tamo se ništa ne dešava.

function isFullscreen() {
  return !!(document.fullscreenElement || document.webkitFullscreenElement);
}

export function fullscreenOnFirstTap() {
  const el = document.documentElement;
  const req = el.requestFullscreen || el.webkitRequestFullscreen;
  const enabled = document.fullscreenEnabled || document.webkitFullscreenEnabled;
  if (!req || !enabled) return;
  // Instalirana aplikacija (dodata na početni ekran) je već preko celog ekrana.
  if (window.matchMedia && window.matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches) return;

  const stop = () => {
    window.removeEventListener('pointerup', onTap, true);
    window.removeEventListener('keydown', onKey, true);
  };
  const go = () => {
    stop();
    if (isFullscreen()) return;
    try {
      const p = req.call(el, { navigationUI: 'hide' });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) {
      /* nije dozvoljeno */
    }
  };
  function onTap(e) {
    const t = e.target;
    // Link koji vodi na drugu stranicu i dugme koje samo upravlja celim ekranom preskačemo.
    if (t && t.closest && t.closest('a[href]:not([href^="#"]), [data-no-autofs]')) return;
    go();
  }
  function onKey(e) {
    if (e.key === 'Tab' || e.key === 'Escape' || e.ctrlKey || e.metaKey || e.altKey) return;
    go();
  }
  window.addEventListener('pointerup', onTap, true);
  window.addEventListener('keydown', onKey, true);
}
