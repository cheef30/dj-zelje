// js/ui-codes.js — štampa neiskorišćenih Super Boost kodova (čita ih iz localStorage-a DJ-a).
import { h, $, render } from './dom.js';
import { createStore } from './storage.js';
import { formatCode, isValidCodeFormat } from './logic.js';

const store = createStore();

function init() {
  $('#print-btn').addEventListener('click', () => window.print());
  const data = store.get('djz_codes');
  const st = store.get('djz_state');
  const venue = st && typeof st.name === 'string' ? st.name : '';
  const codes = data && data.codes && typeof data.codes === 'object' ? data.codes : {};
  const unused = Object.keys(codes)
    .filter((c) => isValidCodeFormat(c) && codes[c] && !codes[c].u)
    .sort((a, b) => (codes[a].c || 0) - (codes[b].c || 0) || (a < b ? -1 : 1));
  if (!store.ok) {
    $('#codes-info').textContent = 'Pregledač ne daje pristup sačuvanim kodovima. Prepiši ih iz DJ panela (Svi kodovi).';
  } else if (!unused.length) {
    $('#codes-info').textContent = 'Nema slobodnih kodova. Napravi nove u DJ panelu.';
  } else {
    $('#codes-info').textContent = `${unused.length} slobodnih kodova`;
  }
  render($('#sheet'), unused.map((c) =>
    h('div', { class: 'code-slip' },
      h('div', { class: 'cs-head' }, h('span', null, 'Super Boost'), venue ? h('span', { class: 'cs-venue' }, venue) : null),
      h('div', { class: 'cs-code' }, formatCode(c)),
      h('div', { class: 'cs-help' }, 'Važi jednom. Pritisni munju pored pesme i upiši kod.'))));
}

init();
