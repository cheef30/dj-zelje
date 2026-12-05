// js/demo.js — demo režim: 8–15 simuliranih gostiju sa različitih stolova.
// NE koristi mrežu: svaki „gost” šalje poruke direktno hostu (host.handleLocal),
// kroz istu validaciju i istu logiku (logic.js) kao pravi gosti.
import { DEDICATIONS } from './logic.js';

export const DEMO_SONGS = [
  ['Ceca', 'Lepi grome moj'],
  ['Đorđe Balašević', 'Ringišpil'],
  ['Lepa Brena', 'Čačak, Čačak'],
  ['Zdravko Čolić', 'Ti si mi u krvi'],
  ['Bajaga i Instruktori', 'Moji drugovi'],
  ['Riblja Čorba', 'Lutka sa naslovne strane'],
  ['Bijelo Dugme', 'Đurđevdan'],
  ['Aca Lukas', 'Lična karta'],
  ['Parni Valjak', 'Jesen u meni'],
  ['Zana', 'Dodirni mi kolena'],
  ['Ekatarina Velika', 'Par godina za nas'],
  ['Dino Merlin', 'Kad si rekla da me voliš'],
  ['Severina', 'Moja štikla'],
  ['Marija Šerifović', 'Molitva'],
  ['Goran Bregović', 'Kalašnjikov'],
  ['Halid Bešlić', 'Romanija'],
  ['Električni Orgazam', 'Igra rokenrol cela Jugoslavija'],
  ['Prljavo Kazalište', 'Ne zovi mama doktora'],
  ['Van Gogh', 'Klinček stoji pod oblokom'],
  ['Queen', 'Bohemian Rhapsody'],
  ['Dua Lipa', 'Levitating'],
  ['The Weeknd', 'Blinding Lights'],
  ['ABBA', 'Dancing Queen'],
  ['Daft Punk', 'Get Lucky'],
  ['Shakira', "Hips Don't Lie"],
  ['Bon Jovi', "Livin' on a Prayer"],
  ['Michael Jackson', 'Billie Jean'],
  ['Avicii', 'Wake Me Up'],
  ['Mark Ronson', 'Uptown Funk'],
  ['Calvin Harris', 'Summer'],
  ['Eagles', 'Hotel California'],
  ['Coldplay', 'Viva La Vida'],
  ['Harry Styles', 'As It Was'],
  ['Luis Fonsi', 'Despacito'],
];

/**
 * Pokreće simulaciju. Vraća objekat sa stop() i running.
 * @param {import('./host.js').Host} host
 * @param {(n:number)=>number} randInt
 */
export function startDemo(host, randInt) {
  const count = 8 + randInt(8); // 8–15 gostiju
  const tablesPool = [];
  for (let t = 1; t <= 20; t++) tablesPool.push(t);
  const guests = [];
  for (let i = 0; i < count; i++) {
    const table = tablesPool.splice(randInt(tablesPool.length), 1)[0];
    const gid = `demo-gost-${i + 1}-${randInt(1e6).toString(36).padStart(4, '0')}`;
    guests.push({ gid, table });
    host.handleLocal({ gid, table }, { t: 'hello', role: 'guest', gid, table });
  }
  let rid = 0;
  let boosts = 0;
  let timer = null;
  let running = true;

  const pick = (arr) => arr[randInt(arr.length)];
  const nextRid = () => `demo${++rid}`;

  function unusedCode() {
    const list = Object.keys(host.codes.codes).filter((c) => !host.codes.codes[c].u);
    return list.length ? pick(list) : null;
  }

  function propose(g) {
    const [artist, title] = pick(DEMO_SONGS);
    host.handleLocal(g, { t: 'propose', rid: nextRid(), song: { artist, title } });
  }

  function voteSomething(g) {
    const q = host.state.queue;
    if (!q.length) return propose(g);
    const item = pick(q);
    const voted = item.voters[g.gid] !== undefined;
    // Uglavnom glasaju, retko povuku glas.
    if (voted && randInt(10) > 0) return;
    host.handleLocal(g, { t: 'vote', rid: nextRid(), id: item.id, on: !voted });
  }

  function boostSomething(g) {
    const code = unusedCode();
    const q = host.state.queue.filter((x) => !x.boostAt);
    if (!code || !q.length) return voteSomething(g);
    const ded = pick(DEDICATIONS.filter((d) => d.id !== 'none')).id;
    const res = host.handleLocal(g, { t: 'boost', rid: nextRid(), code, id: pick(q).id, ded });
    if (res && res.ok) boosts++;
  }

  function act() {
    const g = pick(guests);
    const r = randInt(100);
    if (r < 40) propose(g);
    else if (r < 93 || boosts >= 6) voteSomething(g);
    else boostSomething(g);
  }

  function loop() {
    if (!running) return;
    if (host.state.active) act();
    timer = setTimeout(loop, 1500 + randInt(2500));
  }

  // Brz početak da lista ne bude prazna.
  setTimeout(() => running && propose(guests[0]), 300);
  setTimeout(() => running && propose(guests[1]), 900);
  setTimeout(() => running && propose(guests[2 % guests.length]), 1500);
  setTimeout(() => running && boostSomething(guests[3 % guests.length]), 4000);
  timer = setTimeout(loop, 2200);

  return {
    count,
    get running() {
      return running;
    },
    stop() {
      running = false;
      clearTimeout(timer);
    },
    resume() {
      if (running) return;
      running = true;
      loop();
    },
  };
}
