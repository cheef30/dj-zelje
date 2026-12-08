// js/dom.js — mali pomoćnici za DOM. NIKAD innerHTML: samo createElement i textContent.

// Stara adresa (GitHub Pages) vodi na novu (Vercel), na istu stranicu sa istim parametrima.
if (location.hostname === 'cheef30.github.io') {
  location.replace(`https://dj-zelje.vercel.app${location.pathname.replace(/^\/dj-zelje/, '')}${location.search}${location.hash}`);
}

/**
 * h('button', { class: 'btn', onclick: fn, 'aria-label': 'x' }, 'Tekst', childEl)
 * Svi stringovi postaju tekstualni čvorovi, pa podaci gostiju ne mogu da ubace HTML.
 */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const key of Object.keys(attrs)) {
      const v = attrs[key];
      if (v === undefined || v === null || v === false) continue;
      if (key === 'class') el.className = v;
      else if (key === 'text') el.textContent = v;
      else if (key === 'dataset') Object.assign(el.dataset, v);
      else if (key.startsWith('on') && typeof v === 'function') el.addEventListener(key.slice(2), v);
      else if (key === 'value') el.value = v;
      else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'hidden') el[key] = !!v;
      else el.setAttribute(key, v === true ? '' : String(v));
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

const SVGNS = 'http://www.w3.org/2000/svg';

/** SVG ikonica iz icons.svg (dekorativna; tekst ili aria-label nosi značenje). */
export function icon(name, cls = '') {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('class', cls ? `i ${cls}` : 'i');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(SVGNS, 'use');
  use.setAttribute('href', `./icons.svg#i-${name}`);
  svg.appendChild(use);
  return svg;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function $(sel, root = document) {
  return root.querySelector(sel);
}

export function $all(sel, root = document) {
  return Array.from(root.querySelectorAll(sel));
}

export function show(el, visible = true) {
  if (el) el.hidden = !visible;
}

/** Zamenjuje decu elementa novim sadržajem. */
export function render(el, ...children) {
  clear(el);
  append(el, children);
  return el;
}

/** Kratka poruka na dnu ekrana (snackbar). Najviše dve odjednom. Vraća funkciju za zatvaranje. */
export function snackbar(text, { action, onAction, timeout = 4000, tone = '' } = {}) {
  let host = document.getElementById('snackbar-host');
  if (!host) {
    host = h('div', { id: 'snackbar-host', class: 'snackbar-host', role: 'status', 'aria-live': 'polite' });
    document.body.appendChild(host);
  }
  let done = false;
  const close = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (bar.parentNode) bar.parentNode.removeChild(bar);
  };
  const bar = h('div', { class: `snackbar ${tone}` },
    tone === 'tone-err' ? icon('alert', 'snackbar-icon') : null,
    h('span', { class: 'snackbar-text' }, text));
  if (action) {
    bar.appendChild(
      h('button', {
        class: 'snackbar-action',
        type: 'button',
        onclick: () => {
          close();
          if (onAction) onAction();
        },
      }, action),
    );
  }
  while (host.children.length >= 2) host.removeChild(host.firstChild);
  host.appendChild(bar);
  const timer = setTimeout(close, timeout);
  return close;
}

/** Jednostavan modal za potvrdu (bez <dialog>, radi i na iOS 15.0). */
export function confirmBox(title, text, okLabel = 'Da', cancelLabel = 'Otkaži') {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const finish = (v) => {
      document.removeEventListener('keydown', onKey);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (prev && prev.focus) prev.focus();
      resolve(v);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') finish(false);
    };
    const okBtn = h('button', { class: 'btn btn-danger', type: 'button', onclick: () => finish(true) }, okLabel);
    const overlay = h('div', { class: 'modal-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' },
      h('div', { class: 'modal' },
        h('h2', { id: 'modal-title' }, title),
        text ? h('p', null, text) : null,
        h('div', { class: 'modal-actions' },
          h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => finish(false) }, cancelLabel),
          okBtn)));
    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKey);
    okBtn.focus();
  });
}

export function fmtTime(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function fmtDate(ts) {
  const d = new Date(ts);
  return `${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}.`;
}

/** Kopiranje u clipboard sa rezervnom varijantom. */
export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) {
    /* rezervna varijanta ispod */
  }
  const ta = h('textarea', { class: 'visually-hidden', readonly: true });
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (e) {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

/** Bazna adresa aplikacije (radi i lokalno i na GitHub Pages podfolderu). */
export function appBase() {
  return location.origin + location.pathname.replace(/[^/]*$/, '');
}
