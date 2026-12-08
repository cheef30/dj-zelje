// js/ui-qr.js — kartice sa STALNIM QR kodovima za stolove (qr.html?org=<slug>&loc=<slug>&ime=<naziv>).
// QR vodi na /a/<organizacija>[/<lokacija>]?sto=N i važi svake večeri.
import { h, $, show, render } from './dom.js';
import { loadQr, qrSvg } from './qr.js';
import { libErrorText } from './loader.js';
import * as L from './logic.js';

const params = new URLSearchParams(location.search);
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const org = params.get('org') || '';
const loc = params.get('loc') || '';

function venueName() {
  // Ime dolazi iz linka (prikazuje se samo kao tekst).
  const fromUrl = L.cleanText(params.get('ime') || '');
  return fromUrl ? fromUrl.slice(0, 80) : '';
}

function baseUrl() {
  return `${location.origin}/a/${org}${loc ? `/${loc}` : ''}`;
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
    const url = `${baseUrl()}?sto=${n}`;
    cards.push(h('article', { class: 'table-card', dataset: { table: String(n) } },
      h('div', { class: 'tc-venue' }, name),
      h('div', { class: 'tc-table' }, `Sto ${n}`),
      qrSvg(url, { label: `QR kod za sto ${n}`, ecl: 'M' }),
      h('div', { class: 'tc-cta' }, 'Skeniraj', h('br'), h('span', null, 'i predloži pesmu')),
      h('div', { class: 'tc-mark' }, h('img', { src: './favicon.svg', alt: '' }), 'DJ Želje')));
  }
  render(sheet, cards);
  const pages = fmt === 'a6' ? cards.length : Math.ceil(cards.length / 4);
  $('#qr-info').textContent = `${cards.length} kartica · ${pages} ${pages === 1 ? 'strana' : pages < 5 ? 'strane' : 'strana'}`;
}

function init() {
  if (!SLUG_RE.test(org) || org.length > 40 || (loc && (!SLUG_RE.test(loc) || loc.length > 40))) {
    error('Link nije ispravan. Otvori ovu stranicu preko dugmeta „QR kartice” u DJ panelu ili u administraciji.');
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
