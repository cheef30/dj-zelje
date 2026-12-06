// Unit testovi za js/logic.js — pokretanje: node --test
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../js/logic.js';

const MIN = 60 * 1000;
const T0 = Date.UTC(2026, 11, 5, 21, 0, 0);

function live(settings) {
  const s = L.createState('Pab Sidro – DJ Marko', settings);
  L.startSession(s, T0);
  return s;
}
const g = (gid, table = null) => ({ gid, table });
const song = (artist, title, extra = {}) => ({ artist, title, ...extra });
function seqRand(values) {
  let i = 0;
  return (n) => values[i++ % values.length] % n;
}
function mathRand() {
  return (n) => Math.floor(Math.random() * n);
}

describe('tekst i normalizacija', () => {
  test('toAsciiLower: ćirilica, kvačice, đ→dj', () => {
    assert.equal(L.toAsciiLower('Ђорђе Балашевић'), 'djordje balasevic');
    assert.equal(L.toAsciiLower('ČĆŠŽĐ džep'), 'ccszdj dzep');
    assert.equal(L.toAsciiLower('Љубав и Његош'), 'ljubav i njegos');
  });

  test('slugify: samo [a-z0-9-], bez duplih crtica', () => {
    assert.equal(L.slugify('Pab Sidro – DJ Marko'), 'pab-sidro-dj-marko');
    assert.equal(L.slugify('Kafić „Đurđevak” & Žabac!!'), 'kafic-djurdjevak-zabac');
    assert.equal(L.slugify('Ћевабџиница'), 'cevabdzinica');
    assert.equal(L.slugify('   '), 'dj');
    assert.equal(L.slugify('🎧🎧'), 'dj');
    assert.ok(L.slugify('a'.repeat(80)).length <= 30);
    assert.ok(!L.slugify('abc ' + 'd'.repeat(26) + ' efg').endsWith('-'));
  });

  test('makePeerId je validan PeerJS ID', () => {
    const id = L.makePeerId('Pab Sidro – DJ Marko', 'k3m9xz');
    assert.equal(id, 'djz-pab-sidro-dj-marko-k3m9xz');
    assert.ok(L.PEER_ID_RE.test(id));
    assert.ok(L.isValidHostId(id));
    assert.ok(!L.isValidHostId('djz--x'));
    assert.ok(!L.isValidHostId('<script>'));
    assert.ok(!L.isValidHostId('drugi-id'));
  });

  test('normalizeSongText: kvačice, ćirilica, feat., official video', () => {
    assert.equal(L.normalizeSongText('Lepi Grome Moj (Official Video)'), 'lepi grome moj');
    assert.equal(L.normalizeSongText('Лепи громе мој'), 'lepi grome moj');
    assert.equal(L.normalizeSongText('Đurđevdan'), 'djurdjevdan');
    assert.equal(L.normalizeSongText('Djurdjevdan'), 'djurdjevdan');
    assert.equal(L.normalizeSongText('Uptown Funk (feat. Bruno Mars)'), 'uptown funk');
    assert.equal(L.normalizeSongText('Uptown Funk ft. Bruno Mars'), 'uptown funk');
    assert.equal(L.normalizeSongText('Uptown Funk feat Bruno Mars'), 'uptown funk');
    assert.equal(L.normalizeSongText('Song - Official Music Video'), 'song');
    assert.equal(L.normalizeSongText("Don't Stop Me Now"), 'dont stop me now');
    assert.equal(L.normalizeSongText('Bohemian Rhapsody [Remastered 2011]'), 'bohemian rhapsody');
  });

  test('normalizeSongText: remix ostaje', () => {
    assert.equal(L.normalizeSongText('Song (Remix)'), 'song remix');
    assert.notEqual(L.normalizeSongText('Song (Remix)'), L.normalizeSongText('Song'));
    assert.equal(L.normalizeSongText('Song (feat. X) [DJ Y Remix]'), 'song dj y remix');
    assert.equal(L.normalizeSongText('Song ft. X - Remix'), 'song remix');
    assert.equal(L.normalizeSongText('Song (Live)'), 'song live');
  });

  test('songKeys: Deezer ID + normalizovan tekst', () => {
    assert.deepEqual(L.songKeys(song('Ceca', 'Lepi grome moj', { id: 1556613872 })), ['dz:1556613872', 't:ceca|lepi grome moj']);
    assert.deepEqual(L.songKeys(song('ЦЕЦА', 'Lepi grome moj (Official Video)')), ['t:ceca|lepi grome moj']);
  });

  test('formatWait', () => {
    assert.equal(L.formatWait(23 * MIN), '23 min');
    assert.equal(L.formatWait(22 * MIN + 1), '23 min');
    assert.equal(L.formatWait(5000), '1 min');
  });
});

describe('redosled liste', () => {
  test('boost → glasovi → vreme predloga', () => {
    const s = live({ maxPerHour: 10, cooldownMin: 60 });
    L.proposeSong(s, g('a1aaaaaa', 1), song('A', 'Prva'), T0);
    L.proposeSong(s, g('b1bbbbbb', 2), song('B', 'Druga'), T0 + 1000);
    L.proposeSong(s, g('c1cccccc', 3), song('C', 'Treća'), T0 + 2000);
    L.proposeSong(s, g('d1dddddd', 4), song('D', 'Četvrta'), T0 + 3000);
    const [q1, q2, q3, q4] = s.queue.map((x) => x.id);
    // Treća dobija 2 dodatna glasa, Druga 1.
    L.vote(s, g('x1xxxxxx', 5), q3, true, T0 + 4000);
    L.vote(s, g('y1yyyyyy', 6), q3, true, T0 + 4000);
    L.vote(s, g('x1xxxxxx', 5), q2, true, T0 + 4000);
    assert.deepEqual(L.sortQueue(s.queue).map((x) => x.title), ['Treća', 'Druga', 'Prva', 'Četvrta']);
    // Boost: Četvrta pa Prva (ko pre boostuje, ide pre), iako imaju po 1 glas.
    const store = L.createCodeStore();
    const codes = L.generateCodes(store, 2, T0, mathRand());
    assert.ok(L.boost(s, store, g('z1zzzzzz', 7), { code: codes[0], id: q4, ded: 'none' }, T0 + 5000).ok);
    assert.ok(L.boost(s, store, g('w1wwwwww', 8), { code: codes[1], id: q1, ded: 'none' }, T0 + 6000).ok);
    assert.deepEqual(L.sortQueue(s.queue).map((x) => x.title), ['Četvrta', 'Prva', 'Treća', 'Druga']);
  });

  test('isti broj glasova → ranije predložena ide pre', () => {
    const s = live();
    L.proposeSong(s, g('a1aaaaaa'), song('A', 'Kasnija'), T0 + 5000);
    L.proposeSong(s, g('b1bbbbbb'), song('B', 'Ranija'), T0 + 1000);
    assert.deepEqual(L.sortQueue(s.queue).map((x) => x.title), ['Ranija', 'Kasnija']);
  });
});

describe('ograničenja', () => {
  test('najviše 2 predloga na sat, klizni prozor od 60 min', () => {
    const s = live();
    const me = g('guest0001', 4);
    assert.ok(L.proposeSong(s, me, song('A', 'Jedan'), T0).ok);
    assert.ok(L.proposeSong(s, me, song('B', 'Dva'), T0 + 10 * MIN).ok);
    const r = L.proposeSong(s, me, song('C', 'Tri'), T0 + 37 * MIN);
    assert.equal(r.ok, false);
    assert.equal(r.msg, 'Iskoristio si predloge za ovaj sat. Sledeći predlog za 23 min.');
    assert.equal(L.proposalsLeft(s, me.gid, T0 + 37 * MIN), 0);
    // Posle 60 min od prvog predloga otvara se jedno mesto.
    assert.ok(L.proposeSong(s, me, song('C', 'Tri'), T0 + 60 * MIN).ok);
    assert.equal(L.proposeSong(s, me, song('D', 'Četiri'), T0 + 61 * MIN).ok, false);
    assert.ok(L.proposeSong(s, me, song('D', 'Četiri'), T0 + 70 * MIN).ok);
  });

  test('limit je podesiv', () => {
    const s = live();
    L.setMaxPerHour(s, 3);
    const me = g('guest0001');
    for (let i = 0; i < 3; i++) assert.ok(L.proposeSong(s, me, song('A', `P${i}`), T0 + i).ok);
    assert.equal(L.proposeSong(s, me, song('A', 'P4'), T0 + 10).ok, false);
    L.setMaxPerHour(s, 99);
    assert.equal(s.settings.maxPerHour, L.LIMITS.MAX_PER_HOUR);
  });

  test('duplikat postaje glas i NE troši limit', () => {
    const s = live();
    const a = g('guestaaaa', 1);
    const b = g('guestbbbb', 2);
    L.proposeSong(s, a, song('Ceca', 'Lepi grome moj', { id: 1556613872 }), T0);
    L.proposeSong(s, b, song('X', 'Jedan'), T0);
    L.proposeSong(s, b, song('X', 'Dva'), T0);
    // b je iskoristio limit, ali predlog postojeće pesme je glas.
    const r = L.proposeSong(s, b, song('CECA', 'Lepi Grome Moj (Official Video)'), T0 + MIN);
    assert.ok(r.ok);
    assert.equal(r.msg, L.MSG.alreadyQueuedVote);
    assert.equal(s.queue.length, 3);
    assert.equal(L.voteCount(s.queue[0]), 2);
    // Ponovni predlog iste pesme ne dodaje drugi glas.
    const r2 = L.proposeSong(s, b, song('Ceca', 'Lepi grome moj', { id: 1556613872 }), T0 + MIN);
    assert.equal(r2.msg, L.MSG.alreadyVoted);
    assert.equal(L.voteCount(s.queue[0]), 2);
  });

  test('duplikat preko ćirilice i bez kvačica', () => {
    const s = live();
    L.proposeSong(s, g('guestaaaa'), song('Bijelo Dugme', 'Đurđevdan'), T0);
    const r = L.proposeSong(s, g('guestbbbb'), song('Бијело Дугме', 'Ђурђевдан'), T0);
    assert.equal(r.msg, L.MSG.alreadyQueuedVote);
    const r2 = L.proposeSong(s, g('guestcccc'), song('bijelo dugme', 'Djurdjevdan'), T0);
    assert.equal(r2.msg, L.MSG.alreadyQueuedVote);
    assert.equal(s.queue.length, 1);
    assert.equal(L.voteCount(s.queue[0]), 3);
  });

  test('cooldown posle puštanja (podesiv 30–120 min)', () => {
    const s = live();
    const r = L.proposeSong(s, g('guestaaaa'), song('A', 'Hit'), T0);
    L.markPlayed(s, r.item.id, T0 + MIN);
    const again = L.proposeSong(s, g('guestbbbb'), song('A', 'Hit'), T0 + 31 * MIN);
    assert.equal(again.ok, false);
    assert.equal(again.msg, 'Ova pesma je skoro puštena. Može ponovo za 30 min.');
    assert.ok(L.proposeSong(s, g('guestbbbb'), song('A', 'Hit'), T0 + 61 * MIN).ok);
    L.setCooldown(s, 5);
    assert.equal(s.settings.cooldownMin, 30);
    L.setCooldown(s, 500);
    assert.equal(s.settings.cooldownMin, 120);
  });

  test('odbijena pesma ne može ponovo do kraja večeri; poništi radi', () => {
    const s = live();
    const r = L.proposeSong(s, g('guestaaaa'), song('A', 'Loša'), T0);
    const snap = L.rejectItem(s, r.item.id, T0 + 1000);
    assert.equal(s.queue.length, 0);
    const again = L.proposeSong(s, g('guestbbbb'), song('a', 'loša'), T0 + 5 * 60 * MIN);
    assert.equal(again.ok, false);
    assert.equal(again.msg, L.MSG.rejected);
    assert.ok(L.undoReject(s, snap));
    assert.equal(s.queue.length, 1);
    assert.equal(L.proposeSong(s, g('guestcccc'), song('A', 'Loša'), T0).msg, L.MSG.alreadyQueuedVote);
    // Novo veče: endSession briše odbijene.
    const { next } = L.endSession(s, T0 + 1);
    assert.deepEqual(next.rejected, {});
  });

  test('zabranjeni izvođači i pesme', () => {
    const s = live();
    const r = L.proposeSong(s, g('guestaaaa'), song('Turbo Bend', 'Pesma 1'), T0);
    L.proposeSong(s, g('guestbbbb'), song('Turbo Bend', 'Pesma 2'), T0);
    L.proposeSong(s, g('guestcccc'), song('Drugi', 'Pesma 3'), T0);
    assert.equal(L.banArtist(s, 'TURBO BEND'), 2);
    assert.equal(s.queue.length, 1);
    const x = L.proposeSong(s, g('guestdddd'), song('Turbo Bend feat. Neko', 'Pesma 9'), T0);
    assert.equal(x.ok, false);
    assert.equal(x.msg, 'DJ je isključio ovu pesmu.');
    const banned = L.banSongItem(s, s.queue[0].id);
    assert.equal(banned.title, 'Pesma 3');
    assert.equal(L.proposeSong(s, g('guesteeee'), song('drugi', 'PESMA 3'), T0).msg, 'DJ je isključio ovu pesmu.');
    assert.ok(L.unban(s, 0));
    assert.ok(L.proposeSong(s, g('guestffff'), song('Turbo Bend', 'Pesma 9'), T0).ok);
  });

  test('najviše 40 pesama u listi', () => {
    const s = live({ maxPerHour: 10, cooldownMin: 60 });
    for (let i = 0; i < 40; i++) assert.ok(L.proposeSong(s, g(`guest${String(i).padStart(4, '0')}`), song('A', `Pesma ${i}`), T0).ok);
    const r = L.proposeSong(s, g('guestnew1'), song('B', 'Nova'), T0);
    assert.equal(r.ok, false);
    assert.equal(r.msg, 'Lista je puna. Glasaj za pesme koje su već na njoj.');
    // Glas i predlog postojeće i dalje rade.
    assert.equal(L.proposeSong(s, g('guestnew1'), song('A', 'Pesma 3'), T0).msg, L.MSG.alreadyQueuedVote);
  });

  test('pauza: predlozi ne, glasanje da', () => {
    const s = live();
    const r = L.proposeSong(s, g('guestaaaa'), song('A', 'Prva'), T0);
    L.setPaused(s, true);
    const p = L.proposeSong(s, g('guestbbbb'), song('B', 'Druga'), T0);
    assert.equal(p.ok, false);
    assert.equal(p.msg, L.MSG.paused);
    assert.ok(L.vote(s, g('guestbbbb'), r.item.id, true, T0).ok);
    assert.equal(L.voteCount(r.item), 2);
    assert.equal(L.proposeSong(s, g('guestcccc'), song('A', 'Prva'), T0).msg, L.MSG.alreadyQueuedVote);
  });

  test('glas: jedan po gostu po pesmi, može da se povuče', () => {
    const s = live();
    const r = L.proposeSong(s, g('guestaaaa'), song('A', 'Prva'), T0);
    const b = g('guestbbbb', 2);
    assert.equal(L.vote(s, b, r.item.id, true, T0).changed, true);
    assert.equal(L.vote(s, b, r.item.id, true, T0).changed, false);
    assert.equal(L.voteCount(r.item), 2);
    assert.equal(L.vote(s, b, r.item.id, false, T0).changed, true);
    assert.equal(L.voteCount(r.item), 1);
    assert.equal(L.vote(s, b, 'q999', true, T0).msg, L.MSG.notInQueue);
  });

  test('neaktivan nastup odbija sve', () => {
    const s = L.createState('X');
    assert.equal(L.proposeSong(s, g('guestaaaa'), song('A', 'B'), T0).ok, false);
  });
});

describe('boost kodovi', () => {
  test('format: 6 znakova bez 0/O/1/I/L', () => {
    const store = L.createCodeStore();
    const codes = L.generateCodes(store, 200, T0, mathRand());
    assert.equal(codes.length, 200);
    assert.equal(new Set(codes).size, 200);
    for (const c of codes) {
      assert.match(c, /^[A-Z2-9]{6}$/);
      assert.ok(!/[0O1IL]/.test(c), c);
      assert.ok(L.isValidCodeFormat(c));
    }
    assert.equal(L.CODE_ALPHABET.length, 31);
  });

  test('generisanje ne pravi duplikate ni sa postojećim kodovima', () => {
    const store = L.createCodeStore();
    // Generator koji uvek vraća isto daje samo jedan kod.
    const first = L.generateCodes(store, 1, T0, seqRand([0]));
    assert.deepEqual(first, ['AAAAAA']);
    const more = L.generateCodes(store, 3, T0, seqRand([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3]));
    assert.deepEqual(more, ['BBBBBB', 'CCCCCC', 'DDDDDD']);
  });

  test('unos: velika/mala slova, razmaci i crtice se ignorišu', () => {
    assert.equal(L.normalizeCode(' k7m-4xr '), 'K7M4XR');
    assert.equal(L.normalizeCode('k7m 4x r'), 'K7M4XR');
    assert.equal(L.normalizeCode('K7M–4XR'), 'K7M4XR');
    assert.equal(L.formatCode('K7M4XR'), 'K7M-4XR');
    assert.ok(!L.isValidCodeFormat('K7M4X0'));
    assert.ok(!L.isValidCodeFormat('K7M4X'));
  });

  test('jednokratan kod + boost nove pesme ne troši limit predloga', () => {
    const s = live();
    const store = L.createCodeStore();
    const [code] = L.generateCodes(store, 1, T0, mathRand());
    const me = g('guestaaaa', 5);
    L.proposeSong(s, me, song('A', 'Jedan'), T0);
    L.proposeSong(s, me, song('A', 'Dva'), T0);
    const r = L.boost(s, store, me, { code: code.toLowerCase().replace(/(...)/, '$1-'), song: song('Nova', 'Pesma'), ded: 'sto' }, T0 + 1000);
    assert.ok(r.ok, r.msg);
    assert.equal(r.msg, L.MSG.boosted);
    assert.equal(s.queue.length, 3);
    assert.equal(L.sortQueue(s.queue)[0].title, 'Pesma');
    assert.equal(r.item.ded.text, 'Za sto 5 🍻');
    assert.equal(r.item.ded.status, 'pending');
    assert.ok(store.codes[code].u > 0);
    // Gost je i dalje na 2 predloga (boost ga nije potrošio).
    assert.equal(L.proposalsLeft(s, me.gid, T0 + 1000), 0);
    assert.equal(s.guests[me.gid].p.length, 2);
    // Drugi put isti kod.
    const r2 = L.boost(s, store, g('guestbbbb'), { code, id: s.queue[0].id, ded: 'none' }, T0 + 2000);
    assert.equal(r2.ok, false);
    assert.equal(r2.msg, 'Kod je već iskorišćen.');
    assert.deepEqual(L.codeStats(store), { total: 1, used: 1, unused: 0 });
  });

  test('neuspešan boost ne troši kod', () => {
    const s = live();
    const store = L.createCodeStore();
    const [code] = L.generateCodes(store, 1, T0, mathRand());
    L.setPaused(s, true);
    const r = L.boost(s, store, g('guestaaaa'), { code, song: song('A', 'B'), ded: 'none' }, T0);
    assert.equal(r.ok, false);
    assert.equal(store.codes[code].u, 0);
    // Posveta „Za sto” bez stola nije dozvoljena.
    L.setPaused(s, false);
    const r2 = L.boost(s, store, g('guestaaaa', null), { code, song: song('A', 'B'), ded: 'sto' }, T0);
    assert.equal(r2.msg, L.MSG.badDedication);
    assert.equal(store.codes[code].u, 0);
    // Već boostovana pesma.
    const [c2] = L.generateCodes(store, 1, T0, mathRand());
    assert.ok(L.boost(s, store, g('guestaaaa'), { code, song: song('A', 'B'), ded: 'none' }, T0).ok);
    const r3 = L.boost(s, store, g('guestbbbb'), { code: c2, song: song('A', 'B'), ded: 'none' }, T0);
    assert.equal(r3.msg, L.MSG.alreadyBoosted);
    assert.equal(store.codes[c2].u, 0);
  });

  test('zaštita od pogađanja: 5 pogrešnih u 10 min → blokada', () => {
    const s = live();
    const store = L.createCodeStore();
    const [code] = L.generateCodes(store, 1, T0, mathRand());
    const me = g('guestaaaa');
    const r = L.proposeSong(s, me, song('A', 'B'), T0);
    for (let i = 0; i < 4; i++) {
      const x = L.boost(s, store, me, { code: 'ZZZZZZ', id: r.item.id, ded: 'none' }, T0 + i * 1000);
      assert.equal(x.ok, false);
      assert.match(x.msg, /^Kod nije ispravan\. Preostalo pokušaja: \d\.$/);
    }
    const fifth = L.boost(s, store, me, { code: 'nije-kod', id: r.item.id, ded: 'none' }, T0 + 5000);
    assert.match(fifth.msg, /blokiran još 10 min/);
    // Sada je blokiran čak i sa ispravnim kodom.
    const blocked = L.boost(s, store, me, { code, id: r.item.id, ded: 'none' }, T0 + 6000);
    assert.equal(blocked.ok, false);
    assert.match(blocked.msg, /^Previše pogrešnih pokušaja/);
    assert.equal(store.codes[code].u, 0);
    // Drugi gost nije blokiran.
    assert.ok(L.boost(s, store, g('guestbbbb'), { code, id: r.item.id, ded: 'none' }, T0 + 7000).ok);
  });

  test('blokada ističe posle 10 min (klizni prozor)', () => {
    const s = live();
    const store = L.createCodeStore();
    const [code] = L.generateCodes(store, 1, T0, mathRand());
    const me = g('guestaaaa');
    const r = L.proposeSong(s, me, song('A', 'B'), T0);
    for (let i = 0; i < 5; i++) L.boost(s, store, me, { code: 'ZZZZZZ', id: r.item.id, ded: 'none' }, T0);
    assert.ok(L.boostBlockWait(s, me.gid, T0 + 9 * MIN) > 0);
    assert.equal(L.boostBlockWait(s, me.gid, T0 + 10 * MIN), 0);
    assert.ok(L.boost(s, store, me, { code, id: r.item.id, ded: 'slavljenik' }, T0 + 10 * MIN).ok);
  });
});

describe('posvete', () => {
  test('samo šabloni, na TV tek posle odobrenja', () => {
    assert.equal(L.dedicationText('sto', 4), 'Za sto 4 🍻');
    assert.equal(L.dedicationText('slavljenik', null), 'Za slavljenika 🎂');
    assert.equal(L.dedicationText('none', 4), '');
    assert.equal(L.dedicationText('nesto-drugo', 4), '');
    const s = live();
    const store = L.createCodeStore();
    const [code] = L.generateCodes(store, 1, T0, mathRand());
    const r = L.boost(s, store, g('guestaaaa', 5), { code, song: song('A', 'B'), ded: 'najlepsa' }, T0);
    assert.equal(L.publicState(s, T0).ded.length, 0);
    assert.equal(L.publicState(s, T0).q[0].d, undefined);
    assert.ok(L.approveDedication(s, r.item.id, T0 + 1000));
    const pub = L.publicState(s, T0 + 1000);
    assert.equal(pub.ded.length, 1);
    assert.equal(pub.ded[0].h, 'Sto 5 je bacio Super Boost!');
    assert.equal(pub.ded[0].x, 'Za najlepšu u lokalu 😍');
    assert.equal(pub.q[0].d, 'Za najlepšu u lokalu 😍');
    assert.equal(L.approveDedication(s, r.item.id, T0), false);
  });
});

describe('takmičenje stolova', () => {
  test('glas na puštenoj pesmi = +1 stolu, predlagač +2', () => {
    const s = live();
    const r = L.proposeSong(s, g('guestaaaa', 1), song('A', 'Hit'), T0);
    L.vote(s, g('guestbbbb', 2), r.item.id, true, T0);
    L.vote(s, g('guestcccc', 2), r.item.id, true, T0);
    L.vote(s, g('guestdddd', 3), r.item.id, true, T0);
    L.vote(s, g('guesteeee', null), r.item.id, true, T0);
    // Glasovi za pesmu koja NIJE puštena ne donose bodove.
    const r2 = L.proposeSong(s, g('guestffff', 9), song('B', 'Druga'), T0);
    L.vote(s, g('guestbbbb', 2), r2.item.id, true, T0);
    L.markPlayed(s, r.item.id, T0 + MIN);
    assert.deepEqual(s.tables, { 1: 2, 2: 2, 3: 1 });
    assert.deepEqual(L.leaderboard(s), [[1, 2], [2, 2], [3, 1]]);
    assert.equal(s.nowPlaying.title, 'Hit');
    assert.equal(s.history[0].votes, 5);
    assert.deepEqual(s.history[0].tables, [1, 2, 3]);
    assert.deepEqual(L.sessionStats(s).topTable, { table: 1, points: 2 });
    L.rejectItem(s, r2.item.id, T0);
    assert.equal(s.tables[9], undefined);
  });

  test('Poništi „Pušteno” vraća listu, bodove, „Sada svira” i istoriju', () => {
    const s = live();
    const first = L.proposeSong(s, g('guestaaaa', 1), song('A', 'Prva'), T0);
    L.playItem(s, first.item.id, T0 + MIN);
    const r = L.proposeSong(s, g('guestbbbb', 2), song('B', 'Druga'), T0 + MIN);
    L.vote(s, g('guestcccc', 3), r.item.id, true, T0 + MIN);
    const before = JSON.parse(JSON.stringify({ q: s.queue, t: s.tables, np: s.nowPlaying, h: s.history, p: s.played }));
    const snap = L.playItem(s, r.item.id, T0 + 2 * MIN);
    assert.equal(s.nowPlaying.title, 'Druga');
    assert.equal(s.tables[3], 1);
    assert.equal(L.undoPlayed(s, snap), true);
    assert.deepEqual(JSON.parse(JSON.stringify({ q: s.queue, t: s.tables, np: s.nowPlaying, h: s.history, p: s.played })), before);
    // Ista pesma ponovo može na listu bez čekanja (cooldown je poništen).
    assert.equal(L.cooldownWait(s, r.item.keys, T0 + 3 * MIN), 0);
  });

  test('Poništi „Pušteno” ne radi kad je posle puštena druga pesma', () => {
    const s = live({ maxPerHour: 10, cooldownMin: 60 });
    const a = L.proposeSong(s, g('guestaaaa', 1), song('A', 'Prva'), T0);
    const b = L.proposeSong(s, g('guestbbbb', 2), song('B', 'Druga'), T0);
    const snap = L.playItem(s, a.item.id, T0 + MIN);
    L.playItem(s, b.item.id, T0 + 2 * MIN);
    assert.equal(L.undoPlayed(s, snap), false);
    assert.equal(s.nowPlaying.title, 'Druga');
    assert.equal(s.queue.length, 0);
    assert.equal(L.undoPlayed(s, null), false);
    assert.equal(L.playItem(s, 'q999', T0), null);
  });
});

describe('javno stanje', () => {
  test('nikad ne sadrži guestId', () => {
    const s = live();
    const store = L.createCodeStore();
    const [code] = L.generateCodes(store, 1, T0, mathRand());
    const r = L.proposeSong(s, g('tajni-gost-id-123', 7), song('A', 'B', { cover: 'a66e32378178c8d578473a4dafb44351' }), T0);
    L.boost(s, store, g('drugi-tajni-gost', 3), { code, id: r.item.id, ded: 'sto' }, T0);
    L.approveDedication(s, r.item.id, T0);
    L.markPlayed(s, r.item.id, T0);
    L.proposeSong(s, g('treci-tajni-gost', 2), song('C', 'D'), T0);
    for (const role of ['guest', 'tv']) {
      const json = JSON.stringify(L.publicState(s, T0, role));
      assert.ok(!json.includes('tajni'), json);
    }
  });

  test('TV dobija samo sledećih 5', () => {
    const s = live({ maxPerHour: 10, cooldownMin: 60 });
    for (let i = 0; i < 12; i++) L.proposeSong(s, g(`guest${String(i).padStart(4, '0')}`), song('A', `P${i}`), T0 + i);
    assert.equal(L.publicState(s, T0, 'tv').q.length, 5);
    assert.equal(L.publicState(s, T0, 'guest').q.length, 12);
  });

  test('pun spisak od 40 pesama staje u malu poruku', () => {
    const s = live({ maxPerHour: 10, cooldownMin: 60 });
    for (let i = 0; i < 40; i++) {
      L.proposeSong(s, g(`guest${String(i).padStart(4, '0')}`, (i % 50) + 1),
        song('Ђ'.repeat(100), 'Ж'.repeat(95) + ` ${i}`, { cover: 'a66e32378178c8d578473a4dafb44351', id: 1000 + i }), T0 + i);
    }
    const bytes = Buffer.byteLength(JSON.stringify(L.publicState(s, T0)));
    // Najgori slučaj (dvobajtna slova svuda) — šalje se binarno uz deljenje na delove.
    assert.ok(bytes < 64 * 1024, `bytes=${bytes}`);
  });

  test('lično stanje', () => {
    const s = live();
    const r = L.proposeSong(s, g('guestaaaa'), song('A', 'B'), T0);
    const me = L.personalState(s, 'guestaaaa', T0);
    assert.deepEqual(me.votes, [r.item.id]);
    assert.deepEqual(me.mine, [r.item.id]);
    assert.equal(me.left, 1);
    assert.equal(me.wait, 0);
    L.vote(s, g('guestbbbb'), r.item.id, true, T0);
    const other = L.personalState(s, 'guestbbbb', T0);
    assert.deepEqual(other.votes, [r.item.id]);
    assert.deepEqual(other.mine, []);
  });

  test('„Sada svira” ima id, a lista javlja poslednju dodatu pesmu', () => {
    const s = live({ maxPerHour: 10, cooldownMin: 60 });
    assert.equal(L.publicState(s, T0).la, null);
    const a = L.proposeSong(s, g('guestaaaa'), song('A', 'Prva'), T0);
    const b = L.proposeSong(s, g('guestbbbb'), song('B', 'Druga'), T0);
    L.vote(s, g('guestcccc'), a.item.id, true, T0);
    assert.deepEqual(L.publicState(s, T0, 'tv').la, { i: b.item.id, a: 'B', t: 'Druga' });
    L.markPlayed(s, a.item.id, T0 + MIN);
    assert.equal(L.publicState(s, T0 + MIN).np.i, a.item.id);
  });

  test('pesma iz pretrage se prepoznaje na listi (Deezer id ili naziv)', () => {
    const s = live({ maxPerHour: 10, cooldownMin: 60 });
    L.proposeSong(s, g('guestaaaa'), song('Riblja Čorba', 'Lutka sa naslovne strane', { id: 555 }), T0);
    L.proposeSong(s, g('guestbbbb'), song('Ceca', 'Lepi grome moj'), T0);
    const q = L.publicState(s, T0).q;
    assert.equal(L.queueMatch(q, song('Riblja Corba', 'Nešto drugo', { id: 555 })).pos, 1);
    const m = L.queueMatch(q, song('CECA', 'Lepi grome moj (Official Video)', { id: 777 }));
    assert.equal(m.pos, 2);
    assert.equal(m.item.t, 'Lepi grome moj');
    assert.equal(L.queueMatch(q, song('Ceca', 'Beograd')), null);
    assert.equal(L.queueMatch(null, song('A', 'B')), null);
  });
});

describe('validacija poruka', () => {
  const okSong = { artist: 'Ceca', title: 'Lepi grome moj', id: 1556613872, cover: 'a66e32378178c8d578473a4dafb44351' };

  test('ispravne poruke prolaze', () => {
    assert.deepEqual(L.validateGuestMessage({ t: 'hello', role: 'guest', gid: 'abcd-1234-efgh', table: 4 }, null),
      { t: 'hello', role: 'guest', gid: 'abcd-1234-efgh', table: 4 });
    assert.deepEqual(L.validateGuestMessage({ t: 'hello', role: 'tv' }, null), { t: 'hello', role: 'tv' });
    assert.ok(L.validateGuestMessage({ t: 'propose', rid: 'r1', song: okSong }, 'guest'));
    assert.ok(L.validateGuestMessage({ t: 'vote', rid: 'r2', id: 'q12', on: true }, 'guest'));
    assert.ok(L.validateGuestMessage({ t: 'boost', rid: 'r3', code: 'K7M-4XR', id: 'q1', ded: 'sto' }, 'guest'));
    assert.ok(L.validateGuestMessage({ t: 'boost', rid: 'r3', code: 'K7M4XR', song: { artist: 'A', title: 'B' }, ded: 'none' }, 'guest'));
    assert.deepEqual(L.validateGuestMessage({ t: 'ping' }, 'tv'), { t: 'ping' });
  });

  test('neispravne poruke se odbacuju', () => {
    const bad = [
      null, 'string', 42, [], { t: 5 },
      { t: 'hello', role: 'admin', gid: 'abcdefgh' },
      { t: 'hello', role: 'guest', gid: 'x' },
      { t: 'hello', role: 'guest', gid: 'abcdefgh', table: 51 },
      { t: 'hello', role: 'guest', gid: 'abcdefgh', table: 2.5 },
      { t: 'hello', role: 'guest', gid: 'abcdefgh', extra: 1 },
      { t: 'propose', rid: 'r1', song: { ...okSong, artist: 'a'.repeat(101) } },
      { t: 'propose', rid: 'r1', song: { ...okSong, cover: 'https://evil.example/x.png' } },
      { t: 'propose', rid: 'r1', song: { ...okSong, id: -5 } },
      { t: 'propose', rid: 'r1', song: { ...okSong, html: '<b>' } },
      { t: 'propose', rid: 'r1', song: { artist: '   ', title: 'B' } },
      { t: 'propose', rid: 'r1', song: okSong, admin: true },
      { t: 'propose', rid: '<x>', song: okSong },
      { t: 'propose', song: okSong },
      { t: 'vote', rid: 'r', id: 'q1', on: 'da' },
      { t: 'vote', rid: 'r', id: '../q1', on: true },
      { t: 'boost', rid: 'r', code: 'K7M4XR', id: 'q1', song: okSong, ded: 'none' },
      { t: 'boost', rid: 'r', code: 'K7M4XR', ded: 'none' },
      { t: 'boost', rid: 'r', code: 'K7M4XR', id: 'q1', ded: 'slobodan tekst' },
      { t: 'boost', rid: 'r', code: 'x'.repeat(21), id: 'q1', ded: 'none' },
      { t: 'state' },
      { t: 'ping', x: 1 },
    ];
    for (const m of bad) assert.equal(L.validateGuestMessage(m, 'guest'), null, JSON.stringify(m));
  });

  test('TV ne sme da šalje ništa osim pozdrava', () => {
    assert.equal(L.validateGuestMessage({ t: 'vote', rid: 'r', id: 'q1', on: true }, 'tv'), null);
    assert.equal(L.validateGuestMessage({ t: 'propose', rid: 'r', song: okSong }, 'tv'), null);
    assert.equal(L.validateGuestMessage({ t: 'vote', rid: 'r', id: 'q1', on: true }, null), null);
  });

  test('cleanText uklanja kontrolne i bidi znakove', () => {
    assert.equal(L.cleanText('  Ceca\u202E\u0000  Lepi\n'), 'Ceca Lepi');
    assert.equal(L.cleanText('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert(1)>');
    assert.equal(L.cleanText(5), null);
  });

  test('ograničenje brzine poruka (10 u 10 s)', () => {
    const stamps = [];
    let ok = 0;
    for (let i = 0; i < 15; i++) if (L.allowRate(stamps, T0 + i * 100, 10, 10000)) ok++;
    assert.equal(ok, 10);
    assert.ok(L.allowRate(stamps, T0 + 10001, 10, 10000));
  });

  test('coverUrl prihvata samo md5', () => {
    assert.equal(L.coverUrl('a66e32378178c8d578473a4dafb44351', 56),
      'https://cdn-images.dzcdn.net/images/cover/a66e32378178c8d578473a4dafb44351/56x56-000000-80-0-0.jpg');
    assert.equal(L.coverUrl('javascript:alert(1)'), '');
  });
});

describe('filter psovki', () => {
  const profane = [
    'jebem ti', 'Jebote', 'JEBIGA', 'zajebi', 'odjebi bre',
    'pička', 'picka', 'PIČKO', 'pičkin dim', 'pichka',
    'pizda', 'p1zd4', 'p i z d a', 'p.i.z.d.a', 'p-i-c-k-a',
    'kurac', 'kurčina', 'k u r a c', 'kurcu', 'kurva', 'kurvetina', 'kuuuurva',
    'govno', 'g0vn0', 'sranje', 'drkadžija', 'peder', 'pederčina', 'drolja',
    'šiptar', 'ustaša', 'balija', 'debil', 'kreten', 'retard',
    'јебем', 'пичка', 'курац', 'говно', 'педер', 'курва', 'ПИЗДА',
    'j3b3m', 'jeeeebem', 'j.e.b.e.m', 'nigger', 'bullshit', 'shiiit', 'šupak', 'supak',
    'fuck', 'F*U*C*K', 'motherfucker', 'shit', 'bitch', 'cunt', 'whore',
    'Ceca – Jebem ti život',
  ];
  const clean = [
    'Srce mi kucka', 'Ciganka', 'Kafana na Balkanu', 'Picking up the pieces', 'Pick me up',
    'Potrebna si mi', 'Kurkuma', 'Debela', 'Gospode', 'Sanjam', 'Serija', 'Seri ja', 'Skupljam',
    'Niko kao ja', 'Night Fever', 'Scunthorpe', 'Rasputin', 'Despacito', 'Lepa Brena', 'Ne kunem se',
    'Kuća', 'Kurir', 'Pedeset', 'Pedesetica', 'Prodavač', 'Saša Matić', 'Ceca', 'Uspavanka',
    'Mrak', 'Ludilo', 'Govorim ti', 'Mandarka', 'Anastasija', 'Izranja', 'Supa', 'Supermen',
    'Hit me baby one more time', 'Hotel California', 'Bohemian Rhapsody', 'Shine on you crazy diamond',
    'Shape of you', 'Dancing Queen', 'Ritam kiše', 'Đurđevdan', 'Ringišpil', 'Lutka sa naslovne strane',
    'Jedan dan', 'Ja sam za ples', 'Mi nismo sami', 'Moje bolje ja', 'Picasso', 'Pickpocket',
    'Fagot i klarinet', 'Nigeria', 'Niger', 'Jesen u meni', 'Kad si rekla da me voliš',
    'Moja štikla', 'Molitva', 'Kalašnjikov', 'Romanija', 'Klinček stoji pod oblokom',
    'Ne zovi mama doktora', 'Par godina za nas', 'Igra rokenrol cela Jugoslavija', 'Dodirni mi kolena',
    'Uptown Funk', 'Get Lucky', 'Blinding Lights', 'Levitating', 'Wake Me Up', 'Billie Jean',
    'Ти си ми у крви', 'Лепи громе мој', 'Моји другови', 'Супер', 'Пиксла',
    'Shiitake', 'Sex on fire', 'Cocktail', 'Peacock',
    'Pussycat Dolls', 'Kurtoazija', 'Kurs', 'Pizza', 'Pica', 'Pikado', 'Sirtaki', 'Ustani',
    'Debeli', 'Balada', 'Kreće', 'Retro', 'Šupljina', 'Shupljina',
  ];
  for (const w of profane) test(`pogodak: ${w}`, () => assert.equal(L.containsProfanity(w), true, w));
  test('bez lažnih pogodaka na normalnim rečima i nazivima pesama', () => {
    const fp = clean.filter((w) => L.containsProfanity(w));
    assert.deepEqual(fp, []);
  });

  test('psovka u ručnom predlogu se odbija', () => {
    const s = live();
    const r = L.proposeSong(s, g('guestaaaa'), song('Neko', 'Jeeebem ti'), T0);
    assert.equal(r.ok, false);
    assert.equal(r.msg, L.MSG.profanity);
    assert.equal(L.proposeSong(s, g('guestaaaa'), song('Неко', 'пичка'), T0).ok, false);
    assert.equal(s.queue.length, 0);
    // Odbijeni predlog ne troši limit.
    assert.equal(L.proposalsLeft(s, 'guestaaaa', T0), 2);
  });
});

describe('kraj nastupa', () => {
  test('arhiva i novo stanje zadržava ime i podešavanja', () => {
    const s = live();
    L.setMaxPerHour(s, 4);
    L.setCooldown(s, 90);
    const r = L.proposeSong(s, g('guestaaaa', 3), song('A', 'B'), T0);
    L.markPlayed(s, r.item.id, T0 + 1000);
    const { archive, next } = L.endSession(s, T0 + 2000);
    assert.equal(archive.name, 'Pab Sidro – DJ Marko');
    assert.equal(archive.history.length, 1);
    assert.equal(archive.stats.played, 1);
    assert.equal(archive.stats.guests, 1);
    assert.equal(next.active, false);
    assert.equal(next.queue.length, 0);
    assert.deepEqual(next.settings, { maxPerHour: 4, cooldownMin: 90 });
    assert.equal(next.name, 'Pab Sidro – DJ Marko');
  });
});
