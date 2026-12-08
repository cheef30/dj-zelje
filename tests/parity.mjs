// tests/parity.mjs — ista pravila u JS-u (js/logic.js) i u bazi (private.* preko djz_text_probe).
// Pokretanje: node tests/parity.mjs   (TEST Supabase projekat iz .env.local)
import { readFileSync } from 'node:fs';
import * as L from '../js/logic.js';
import { anonUser } from './sbtest.mjs';

// 1) Svi stringovi iz postojećih unit testova + ručno dodati teški slučajevi.
const src = readFileSync(new URL('./logic.test.mjs', import.meta.url), 'utf8');
const fromTests = new Set();
for (const m of src.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g)) {
  const raw = m[1] !== undefined ? m[1] : m[2];
  try {
    fromTests.add(JSON.parse(`"${raw.replace(/\\'/g, "'").replace(/"/g, '\\"')}"`));
  } catch (e) {
    fromTests.add(raw);
  }
}

const extra = [
  '', ' ', '   Ceca   ', 'Ђорђе Балашевић', 'Đorđe Balašević', 'ЏЕЈ ЉУБАВ ЊЕНА', 'Жељко Јоксимовић – Лане моје',
  'Šaban Šaulić - Dva put sam umro (Live)', 'Bajaga i Instruktori — Moji drugovi [Remastered 2019]',
  'Riblja Čorba | Lutka sa naslovne strane', 'Pink Floyd - Wish You Were Here (feat. Someone)',
  'Artist ft. Drugi - Pesma', 'Song (Radio Edit) (2011 Remaster)', 'Pesma (Uživo)', 'Pesma - Live at Arena',
  'Ceca — Kukavica (Official Video)', 'AC/DC – T.N.T.', 'Guns N\' Roses - Sweet Child O\' Mine',
  'Beyoncé – Halo', 'Motörhead - Ace of Spades', 'Sigur Rós', 'Zdravko Čolić - Ti si mi u krvi',
  'Lepa Brena — Čačak, Čačak', 'Mile Kitić – Kafana na Balkanu (feat. Južni Vetar)',
  'pička', 'p1čka', 'PIČKA MATERINA', 'пичка', 'jebote', 'j e b o t e', 'jeb@ti', 'kurac', 'kuraC!',
  'sh1t', 'bullshit', 'Shitake', 'pickup', 'Picasso', 'supak', 'Supaku', 'supa', 'niga', 'Niagara',
  'fag', 'fagot', 'cunt', 'Scunthorpe', 'motherfucker', 'debil', 'kretenu', 'siptar', 'šiptar', 'Ustaše',
  'Peder', 'pederu', 'drolja', 'whore', 'bitch', 'Bitches Brew',
  'tab\there', 'line\nbreak', 'zero​width', 'rtl‮override', 'bom﻿', 'ctrl\u0007bell',
  'x'.repeat(100), 'x'.repeat(101), 'emoji 🎶 pesma', '🔥🔥🔥', 'Ćevapi i Šljivovica', 'ŽĐŠĆČ žđšćč',
  '(samo zagrada)', '[samo]', 'Pesma (feat. A) - Remix', 'A - B - C', 'A | B', 'A–B', 'A - ', ' - B',
];

const inputs = [...new Set([...fromTests, ...extra])].filter((s) => typeof s === 'string' && s.length <= 400 && !s.includes('\u0000')); // Postgres text ne prima NUL

const user = await anonUser();
let fails = 0;
let checked = 0;
for (let i = 0; i < inputs.length; i += 400) {
  const chunk = inputs.slice(i, i + 400);
  const r = await user.rpc('djz_text_probe', { p_inputs: chunk });
  if (!r.ok || !Array.isArray(r.data)) {
    console.error('djz_text_probe nije uspeo:', r.status, JSON.stringify(r.data).slice(0, 300));
    process.exit(1);
  }
  r.data.forEach((row, j) => {
    const x = chunk[j];
    const js = {
      ascii: L.toAsciiLower(x),
      norm: L.normalizeSongText(x),
      profane: L.containsProfanity(x),
      clean: L.cleanText(x),
    };
    for (const k of Object.keys(js)) {
      checked++;
      const a = js[k];
      const b = row[k];
      if (a !== b) {
        fails++;
        if (fails <= 40) console.log(`RAZLIKA ${k}: ${JSON.stringify(x)}\n   JS:  ${JSON.stringify(a)}\n   SQL: ${JSON.stringify(b)}`);
      }
    }
  });
}

console.log(`Paritet: ${inputs.length} ulaza, ${checked} provera, ${fails} razlika.`);
process.exit(fails ? 1 : 0);
