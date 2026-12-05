// js/qr.js — QR kod kao SVG (createElementNS, bez innerHTML), oštar i za štampu.
import { LIBS } from './config.js';
import { loadLib } from './loader.js';

const SVGNS = 'http://www.w3.org/2000/svg';

export function loadQr() {
  return loadLib(LIBS.qrcode);
}

/** Pravi <svg> sa QR kodom za `text`. Biblioteka mora biti učitana (loadQr). */
export function qrSvg(text, { margin = 4, ecl = 'M', label = 'QR kod' } = {}) {
  const qr = window.qrcode(0, ecl);
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const size = n + margin * 2;
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('class', 'qr');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('data-text', text);
  const bg = document.createElementNS(SVGNS, 'rect');
  bg.setAttribute('width', String(size));
  bg.setAttribute('height', String(size));
  bg.setAttribute('fill', '#ffffff');
  svg.appendChild(bg);
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) d += `M${c + margin} ${r + margin}h1v1h-1z`;
    }
  }
  const path = document.createElementNS(SVGNS, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', '#000000');
  svg.appendChild(path);
  return svg;
}
