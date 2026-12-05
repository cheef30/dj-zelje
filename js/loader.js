// js/loader.js — učitavanje biblioteka sa CDN-a i prikaz jasne greške umesto prazne stranice.
import { h, clear, icon } from './dom.js';

const pending = new Map();

/** Učitava `lib` iz config.LIBS. Vraća globalni objekat biblioteke. */
export function loadLib(lib) {
  if (window[lib.global]) return Promise.resolve(window[lib.global]);
  if (pending.has(lib.url)) return pending.get(lib.url);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = lib.url;
    if (lib.integrity) {
      s.integrity = lib.integrity;
      s.crossOrigin = 'anonymous';
    }
    s.async = true;
    s.onload = () => {
      if (window[lib.global]) resolve(window[lib.global]);
      else reject(new Error(`${lib.name}: biblioteka se nije učitala ispravno.`));
    };
    s.onerror = () => {
      pending.delete(lib.url);
      if (s.parentNode) s.parentNode.removeChild(s);
      reject(new Error(`Ne mogu da učitam biblioteku „${lib.name}”.`));
    };
    document.head.appendChild(s);
  });
  pending.set(lib.url, p);
  return p;
}

/** Prikaz greške preko cele stranice, sa dugmetom za ponovno učitavanje. */
export function showFatal(title, text) {
  const box = h('div', { class: 'fatal', role: 'alert' },
    h('div', { class: 'fatal-card' },
      h('div', { class: 'fatal-icon', 'aria-hidden': 'true' }, icon('alert')),
      h('h1', null, title),
      h('p', null, text),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => location.reload() }, 'Učitaj ponovo')));
  const root = document.getElementById('app') || document.body;
  clear(root);
  root.appendChild(box);
}

export function libErrorText() {
  return 'Proveri internet vezu i probaj ponovo. Ako koristiš blokator reklama ili VPN, isključi ga za ovu stranicu.';
}
