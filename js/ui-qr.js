// js/ui-qr.js — kartice sa QR kodovima za stolove (qr.html?id=<peerId>).
import { h, $, show, render, appBase } from './dom.js';
import { createStore } from './storage.js';
import { loadQr, qrSvg } from './qr.js';
import { libErrorText } from './loader.js';
import * as L from './logic.js';

const params = new URLSearchParams(location.search);
const hostId = params.get('id') || '';
const store = createStore();

function venueName() {
  // Ime dolazi iz linka u DJ panelu (prikazuje se samo kao tekst), a rezervno iz DJ-evog pregledača.
  const fromUrl = L.cleanText(params.get('ime') || '');
  if (fromUrl) return fromUrl.slice(0, 80);
  if (hostId.indexOf('djz-demo-') === 0) return 'Demo · Klub Ponoć';
  const st = store.get('djz_state');
  return st && typeof st.name === 'string' ? st.name : '';
}

function clampTable(v, fallback) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(L.LIMITS.MAX_TABLE, Math.max(1, n));
}

function error(text) {
  $('#qr-error').textContent = text;
  show($('#qr-error'), true);
}

function setPageSize(fmt) {
  // Sadržaj stila pravimo sami (bez podataka korisnika).
  $('#page-size').textContent = fmt === 'a6' ? '@page { size: A6; margin: 5mm; }' : '@page { size: A4; margin: 10mm; }';
}

function build() {
  let from = clampTable($('#from').value, 1);
  let to = clampTable($('#to').value, 20);
  if (to < from) [from, to] = [to, from];
  $('#from').value = String(from);
  $('#to').value = String(to);
  const fmt = $('#fmt').value === 'a6' ? 'a6' : 'a4';
  setPageSize(fmt);
  const sheet = $('#sheet');
  sheet.className = `print-sheet fmt-${fmt}`;
  const name = venueName();
  const cards = [];
  for (let n = from; n <= to; n++) {
    const url = `${appBase()}g.html?id=${encodeURIComponent(hostId)}&sto=${n}`;
    cards.push(h('article', { class: 'table-card', dataset: { table: String(n) } },
      h('div', { class: 'tc-venue' }, name),
      h('div', { class: 'tc-table' }, `Sto ${n}`),
      qrSvg(url, { label: `QR kod za sto ${n}`, ecl: 'M' }),
      h('div', { class: 'tc-cta' }, 'Skeniraj i predloži pesmu 🎶'),
      h('ul', { class: 'tc-steps' },
        h('li', null, '1. Otvori kameru telefona i skeniraj kod'),
        h('li', null, '2. Pretraži pesmu i predloži je DJ-u'),
        h('li', null, '3. Glasaj 👍 za pesme koje voliš')),
      h('div', { class: 'tc-url' }, url)));
  }
  render(sheet, cards);
  const pages = fmt === 'a6' ? cards.length : Math.ceil(cards.length / 4);
  $('#qr-info').textContent = `${cards.length} kartica · ${pages} ${pages === 1 ? 'strana' : pages < 5 ? 'strane' : 'strana'} za štampu. Pre štampe skeniraj jednu karticu telefonom da proveriš.`;
}

function init() {
  if (!L.isValidHostId(hostId)) {
    error('Link nije ispravan. Otvori ovu stranicu preko dugmeta „QR za stolove” u DJ panelu.');
    show($('#qr-form'), false);
    return;
  }
  $('#qr-form').addEventListener('submit', (e) => {
    e.preventDefault();
    build();
  });
  $('#fmt').addEventListener('change', build);
  $('#print-btn').addEventListener('click', () => window.print());
  loadQr().then(build, () => error(`Ne mogu da učitam QR biblioteku. ${libErrorText()}`));
}

init();
