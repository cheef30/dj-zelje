// js/logic.js — ČISTA logika: bez DOM-a, bez mreže, bez localStorage-a.
// Sve funkcije primaju vreme (`now`, u ms) spolja, da bi testovi bili deterministički
// i da bi se sva ograničenja računala isključivo po satu HOSTA (DJ-a).

export const LIMITS = Object.freeze({
  MAX_QUEUE: 40,
  MAX_TEXT: 100,
  PROPOSAL_WINDOW_MS: 60 * 60 * 1000,
  DEFAULT_MAX_PER_HOUR: 2,
  MIN_PER_HOUR: 1,
  MAX_PER_HOUR: 10,
  DEFAULT_COOLDOWN_MIN: 60,
  MIN_COOLDOWN_MIN: 30,
  MAX_COOLDOWN_MIN: 120,
  CODE_LENGTH: 6,
  BAD_CODE_MAX: 5,
  BAD_CODE_WINDOW_MS: 10 * 60 * 1000,
  MSG_RATE_MAX: 10,
  MSG_RATE_WINDOW_MS: 10 * 1000,
  MAX_TABLE: 50,
  TV_NEXT: 5,
  PUBLIC_DEDICATIONS: 5,
  LEADERBOARD: 10,
  HISTORY_MAX: 300,
  ARCHIVE_MAX: 10,
});

// Bez lako zamenljivih karaktera: nema 0/O ni 1/I/L.
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

// Isti regex koji koristi PeerJS server za ID.
export const PEER_ID_RE = /^[A-Za-z0-9]+(?:[ _-][A-Za-z0-9]+)*$/;
export const HOST_ID_RE = /^djz-[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const MSG = Object.freeze({
  notLive: 'DJ trenutno ne nastupa.',
  paused: 'DJ je trenutno pauzirao predloge. Glasanje i dalje radi.',
  banned: 'DJ je isključio ovu pesmu.',
  rejected: 'DJ je već odbio ovu pesmu večeras.',
  full: 'Lista je puna. Glasaj za pesme koje su već na njoj.',
  profanity: 'Unos sadrži nedozvoljene reči.',
  proposed: 'Predlog je poslat DJ-u.',
  alreadyQueuedVote: 'Pesma je već na listi, dodat je tvoj glas.',
  alreadyVoted: 'Pesma je već na listi i već imaš glas za nju.',
  voted: 'Glas je zabeležen.',
  unvoted: 'Glas je povučen.',
  notInQueue: 'Ova pesma više nije na listi.',
  codeInvalid: 'Kod nije ispravan.',
  codeUsed: 'Kod je već iskorišćen.',
  alreadyBoosted: 'Ova pesma je već boostovana i na vrhu je.',
  boosted: 'Boost je uključen. Pesma je na vrhu liste.',
  badDedication: 'Izaberi posvetu sa liste.',
  badInput: 'Neispravan zahtev.',
});

// ---------------------------------------------------------------------------
// Tekst: ćirilica → latinica, kvačice, normalizacija
// ---------------------------------------------------------------------------

const CYR = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', ђ: 'đ', е: 'e', ж: 'ž', з: 'z', и: 'i',
  ј: 'j', к: 'k', л: 'l', љ: 'lj', м: 'm', н: 'n', њ: 'nj', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', ћ: 'ć', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'č', џ: 'dž', ш: 'š',
  // Nekoliko slova iz susednih ćirilica, da se ne bi izgubila pri normalizaciji.
  й: 'j', ё: 'e', ѓ: 'gj', ќ: 'kj', ѕ: 'dz', ы: 'i', э: 'e', ю: 'ju', я: 'ja',
};

/** Mala slova, ćirilica u latinicu, bez kvačica (č/ć→c, š→s, ž→z, đ→dj). */
export function toAsciiLower(input) {
  const s = String(input == null ? '' : input).toLowerCase();
  let out = '';
  for (const ch of s) out += CYR[ch] !== undefined ? CYR[ch] : ch;
  return out
    .replace(/đ/g, 'dj')
    .normalize('NFD')
    .replace(/[\u0300-\u036F]/g, '');
}

/** Slug za peer ID: samo [a-z0-9-], bez duplih i krajnjih crtica, najviše 30 znakova. */
export function slugify(name) {
  const s = toAsciiLower(name)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30)
    .replace(/-+$/g, '');
  return s || 'dj';
}

export function randomToken(len, alphabet, randInt) {
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[randInt(alphabet.length)];
  return out;
}

export const PEER_RAND_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

/** Stabilan peer ID za DJ-a: djz-<slug>-<6 nasumičnih znakova>. */
export function makePeerId(name, rand6) {
  return `djz-${slugify(name)}-${rand6}`;
}

export function isValidHostId(id) {
  return typeof id === 'string' && id.length <= 64 && HOST_ID_RE.test(id) && PEER_ID_RE.test(id);
}

const NOISE_RE = /\b(official|oficijaln\w*|video|audio|lyrics?|tekst|visuali[sz]er|spot|hd|hq|4k|feat|ft|featuring|explicit|clean|remaster(?:ed)?|prod)\b/;

/**
 * Normalizovan tekst za poređenje pesama: mala slova, bez kvačica, bez interpunkcije,
 * bez dodataka tipa „(Official Video)”, „ft. X”, „feat. X”. „remix” ostaje.
 */
export function normalizeSongText(input) {
  let s = toAsciiLower(input).replace(/['’‘`´]/g, '');
  // Zagrade sa „šumom” se brišu, osim ako sadrže remix.
  s = s.replace(/[([{]([^)\]}]*)[)\]}]/g, (m, inner) =>
    /remix/.test(inner) || !NOISE_RE.test(inner) ? ` ${inner} ` : ' ');
  // „ - Official Video” i slični segmenti posle crte.
  s = s
    .split(/\s[-–—|]\s/)
    .filter((seg, i) => i === 0 || /remix/.test(seg) || !NOISE_RE.test(seg))
    .join(' ');
  // „feat. X” / „ft. X” do kraja (remix posle toga ostaje).
  s = s.replace(/(^|\s)(?:feat|ft|featuring)\b\.?(.*)$/, (m, pre, rest) => (/remix/.test(rest) ? ' remix' : ' '));
  return s.replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

/** Svi ključevi pesme: Deezer ID (ako postoji) i normalizovan „izvođač|naziv”. */
export function songKeys(song) {
  const keys = [];
  if (song && Number.isInteger(song.id) && song.id > 0) keys.push(`dz:${song.id}`);
  keys.push(`t:${normalizeSongText(song && song.artist)}|${normalizeSongText(song && song.title)}`);
  return keys;
}

function sharesKey(itemKeys, keys) {
  for (const k of keys) if (itemKeys.indexOf(k) !== -1) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Filter psovki
// ---------------------------------------------------------------------------

const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i', '€': 'e' };

// Koreni koji se traže BILO GDE u reči (dovoljno su specifični da nema lažnih pogodaka).
const PROFANE_CONTAINS = [
  'jeb', 'pizd', 'kurc', 'kurv', 'govn', 'sranj', 'drka', 'peder', 'drolj',
  'siptar', 'ustas', 'balij', 'debil', 'kreten', 'retard', 'lezbac',
  'fuck', 'bitch', 'motherf', 'whore',
];
// Reči koje se proveravaju CELE (sa dozvoljenim nastavcima), jer se koren javlja u normalnim rečima.
// Proveravaju se na obliku sa sažetim ponovljenim slovima.
const PROFANE_WORDS = [
  /^pick(?:a|e|i|o|u|om|ama|ica|ice|ici|icu|ico|in|ina|ine|inu|etina|etine|aru|ar|ari)$/,
  /^kurac$/,
  /^supa?k(?:a|e|u|om|ovi|ove)?$/,
  /^supci?$/,
  /^cunts?$/,
  /^niga[sz]?$/,
  /^fag(?:s)?$/,
  /^(?:bul)?shit(?:s|ty|y|er|ter|head)?$/,
];
// Reči čiji oblik zavisi od dvostrukih slova (nigger ≠ Niger) — proveravaju se na NESAŽETOM obliku.
const PROFANE_RAW_WORDS = [
  /^nigg(?:er|a|ah|az)s?$/,
  /^faggots?$/,
];

function profanityTokens(text) {
  let s = toAsciiLower(text);
  let mapped = '';
  for (const ch of s) mapped += LEET[ch] !== undefined ? LEET[ch] : ch;
  // Sve što nije slovo postaje razmak (tačke, crtice, zvezdice…).
  const raw = mapped.replace(/[^a-z]+/g, ' ').trim().split(' ').filter(Boolean);
  // Spoji nizove pojedinačnih slova: „p i c k a” → „picka”.
  const tokens = [];
  let run = '';
  for (const t of raw) {
    if (t.length === 1) { run += t; continue; }
    if (run) { tokens.push(run); run = ''; }
    tokens.push(t);
  }
  if (run) tokens.push(run);
  return tokens;
}

function tokenIsProfane(token) {
  for (const root of PROFANE_CONTAINS) if (token.indexOf(root) !== -1) return true;
  for (const re of PROFANE_WORDS) if (re.test(token)) return true;
  return false;
}

/** true ako tekst sadrži psovku ili uvredu (latinica, ćirilica, bez kvačica, zamene karaktera). */
export function containsProfanity(text) {
  for (const raw of profanityTokens(text)) {
    for (const re of PROFANE_RAW_WORDS) if (re.test(raw)) return true;
    // Ponovljena slova: „jeeeebem” → „jebem”.
    const t = raw.replace(/(.)\1+/g, '$1');
    if (tokenIsProfane(t)) return true;
    // Varijanta bez „ch/sh/zh” (pichka → picka).
    const v = t.replace(/ch/g, 'c').replace(/sh/g, 's').replace(/zh/g, 'z');
    if (v !== t && tokenIsProfane(v)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Boost kodovi
// ---------------------------------------------------------------------------

/** Velika slova, bez razmaka i crtica. */
export function normalizeCode(input) {
  return String(input == null ? '' : input).toUpperCase().replace(/[\s\-–—_.]/g, '');
}

export function isValidCodeFormat(code) {
  if (typeof code !== 'string' || code.length !== LIMITS.CODE_LENGTH) return false;
  for (const ch of code) if (CODE_ALPHABET.indexOf(ch) === -1) return false;
  return true;
}

/** Za prikaz i štampu: „K7M-4XR”. */
export function formatCode(code) {
  return code.length === 6 ? `${code.slice(0, 3)}-${code.slice(3)}` : code;
}

export function createCodeStore() {
  return { v: 1, codes: {} };
}

/** Pravi `n` novih jedinstvenih kodova. `randInt(n)` vraća ceo broj u [0, n). */
export function generateCodes(store, n, now, randInt) {
  const out = [];
  let guard = 0;
  while (out.length < n && guard < n * 1000) {
    guard++;
    const c = randomToken(LIMITS.CODE_LENGTH, CODE_ALPHABET, randInt);
    if (store.codes[c]) continue;
    store.codes[c] = { c: now, u: 0, t: null };
    out.push(c);
  }
  return out;
}

export function codeStats(store) {
  let total = 0;
  let used = 0;
  for (const k of Object.keys(store.codes)) {
    total++;
    if (store.codes[k].u) used++;
  }
  return { total, used, unused: total - used };
}

// ---------------------------------------------------------------------------
// Posvete (samo šabloni)
// ---------------------------------------------------------------------------

export const DEDICATIONS = Object.freeze([
  { id: 'sto', label: 'Za sto {sto} 🍻', needsTable: true },
  { id: 'slavljenik', label: 'Za slavljenika 🎂' },
  { id: 'sank', label: 'Za ekipu sa šanka 🔥' },
  { id: 'najlepsa', label: 'Za najlepšu u lokalu 😍' },
  { id: 'none', label: 'Bez posvete' },
]);

export function dedicationText(id, table) {
  const d = DEDICATIONS.find((x) => x.id === id);
  if (!d || d.id === 'none') return '';
  if (d.needsTable) return table ? d.label.replace('{sto}', String(table)) : '';
  return d.label;
}

export function dedicationAllowed(id, table) {
  const d = DEDICATIONS.find((x) => x.id === id);
  if (!d) return false;
  if (d.needsTable && !table) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Pomoćne funkcije za vreme i limite
// ---------------------------------------------------------------------------

/** „23 min” (zaokruženo naviše, najmanje 1 min). */
export function formatWait(ms) {
  return `${Math.max(1, Math.ceil(ms / 60000))} min`;
}

/** Klizni prozor: vraća true i beleži poziv ako je dozvoljen. */
export function allowRate(stamps, now, max, windowMs) {
  while (stamps.length && now - stamps[0] >= windowMs) stamps.shift();
  if (stamps.length >= max) return false;
  stamps.push(now);
  return true;
}

function clampInt(v, min, max, fallback) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// ---------------------------------------------------------------------------
// Stanje nastupa
// ---------------------------------------------------------------------------

export function createState(name = '', settings) {
  return {
    v: 1,
    name: String(name || ''),
    active: false,
    startedAt: 0,
    paused: false,
    settings: {
      maxPerHour: settings ? settings.maxPerHour : LIMITS.DEFAULT_MAX_PER_HOUR,
      cooldownMin: settings ? settings.cooldownMin : LIMITS.DEFAULT_COOLDOWN_MIN,
    },
    seq: 0,
    queue: [],
    nowPlaying: null,
    history: [],
    played: {},
    rejected: {},
    banned: [],
    guests: {},
    tables: {},
    stats: { proposals: 0, boosts: 0 },
    tvDed: [],
  };
}

export function startSession(state, now) {
  if (!state.active) {
    state.active = true;
    state.startedAt = now;
  }
  return state;
}

export function voteCount(item) {
  return Object.keys(item.voters).length;
}

export function itemTables(item) {
  const set = {};
  for (const gid of Object.keys(item.voters)) {
    const t = item.voters[gid];
    if (t) set[t] = true;
  }
  return Object.keys(set).map(Number).sort((a, b) => a - b);
}

function idNum(id) {
  return Number(String(id).slice(1)) || 0;
}

/** Redosled: boost (po vremenu boosta) → više glasova → ranije predložena. */
export function compareItems(a, b) {
  const ab = a.boostAt > 0;
  const bb = b.boostAt > 0;
  if (ab !== bb) return ab ? -1 : 1;
  if (ab && bb && a.boostAt !== b.boostAt) return a.boostAt - b.boostAt;
  const va = voteCount(a);
  const vb = voteCount(b);
  if (va !== vb) return vb - va;
  if (a.at !== b.at) return a.at - b.at;
  return idNum(a.id) - idNum(b.id);
}

export function sortQueue(queue) {
  return queue.slice().sort(compareItems);
}

function guestRec(state, gid, now) {
  let g = state.guests[gid];
  if (!g) g = state.guests[gid] = { p: [], bad: [], seen: now };
  g.p = g.p.filter((t) => now - t < LIMITS.PROPOSAL_WINDOW_MS);
  g.bad = g.bad.filter((t) => now - t < LIMITS.BAD_CODE_WINDOW_MS);
  return g;
}

export function registerGuest(state, gid, now) {
  guestRec(state, gid, now);
}

/** Koliko ms gost mora da čeka do sledećeg predloga (0 = može odmah). */
export function proposalWait(state, gid, now) {
  const g = state.guests[gid];
  if (!g) return 0;
  const max = state.settings.maxPerHour;
  const recent = g.p.filter((t) => now - t < LIMITS.PROPOSAL_WINDOW_MS).sort((a, b) => a - b);
  if (recent.length < max) return 0;
  return Math.max(1, recent[recent.length - max] + LIMITS.PROPOSAL_WINDOW_MS - now);
}

export function proposalsLeft(state, gid, now) {
  const g = state.guests[gid];
  const used = g ? g.p.filter((t) => now - t < LIMITS.PROPOSAL_WINDOW_MS).length : 0;
  return Math.max(0, state.settings.maxPerHour - used);
}

/** Koliko ms gost još ima blokiran boost zbog pogrešnih kodova (0 = nije blokiran). */
export function boostBlockWait(state, gid, now) {
  const g = state.guests[gid];
  if (!g) return 0;
  const bad = g.bad.filter((t) => now - t < LIMITS.BAD_CODE_WINDOW_MS).sort((a, b) => a - b);
  if (bad.length < LIMITS.BAD_CODE_MAX) return 0;
  return Math.max(1, bad[bad.length - LIMITS.BAD_CODE_MAX] + LIMITS.BAD_CODE_WINDOW_MS - now);
}

export function cooldownWait(state, keys, now) {
  const cd = state.settings.cooldownMin * 60000;
  let wait = 0;
  for (const k of keys) {
    const t = state.played[k];
    if (t && t + cd > now) wait = Math.max(wait, t + cd - now);
  }
  return wait;
}

export function isRejected(state, keys) {
  for (const k of keys) if (state.rejected[k]) return true;
  return false;
}

export function isBanned(state, song, keys) {
  const artist = normalizeSongText(song.artist);
  for (const b of state.banned) {
    if (b.type === 'artist' && b.norm && b.norm === artist) return true;
    if (b.type === 'song' && sharesKey(b.keys, keys)) return true;
  }
  return false;
}

export function findItem(state, id) {
  return state.queue.find((x) => x.id === id) || null;
}

export function findByKeys(state, keys) {
  return state.queue.find((x) => sharesKey(x.keys, keys)) || null;
}

function tableOrZero(table) {
  return Number.isInteger(table) && table >= 1 && table <= LIMITS.MAX_TABLE ? table : 0;
}

// ---------------------------------------------------------------------------
// Zahtevi gostiju (proverava ih HOST)
// ---------------------------------------------------------------------------

/**
 * Predlog pesme. `ctx` = { gid, table }.
 * opts.viaBoost: predlog kroz boost ne troši limit predloga.
 * Vraća { ok, msg, changed, item? }.
 */
export function proposeSong(state, ctx, song, now, opts = {}) {
  if (!state.active) return { ok: false, msg: MSG.notLive };
  const keys = songKeys(song);
  const g = guestRec(state, ctx.gid, now);
  const existing = findByKeys(state, keys);
  if (existing) {
    if (opts.viaBoost) return { ok: true, changed: false, item: existing };
    if (existing.voters[ctx.gid] !== undefined) return { ok: true, msg: MSG.alreadyVoted, changed: false, item: existing };
    existing.voters[ctx.gid] = tableOrZero(ctx.table);
    return { ok: true, msg: MSG.alreadyQueuedVote, changed: true, item: existing };
  }
  if (state.paused) return { ok: false, msg: MSG.paused };
  if (isBanned(state, song, keys)) return { ok: false, msg: MSG.banned };
  if (isRejected(state, keys)) return { ok: false, msg: MSG.rejected };
  const cd = cooldownWait(state, keys, now);
  if (cd > 0) return { ok: false, msg: `Ova pesma je skoro puštena. Može ponovo za ${formatWait(cd)}.`, waitMs: cd };
  if (containsProfanity(song.artist) || containsProfanity(song.title)) return { ok: false, msg: MSG.profanity };
  if (state.queue.length >= LIMITS.MAX_QUEUE) return { ok: false, msg: MSG.full };
  if (!opts.viaBoost) {
    const wait = proposalWait(state, ctx.gid, now);
    if (wait > 0) return { ok: false, msg: `Iskoristio si predloge za ovaj sat. Sledeći predlog za ${formatWait(wait)}.`, waitMs: wait };
  }
  state.seq += 1;
  const item = {
    id: `q${state.seq}`,
    keys,
    dz: Number.isInteger(song.id) && song.id > 0 ? song.id : 0,
    artist: song.artist,
    title: song.title,
    cover: song.cover || '',
    at: now,
    by: ctx.gid,
    byTable: tableOrZero(ctx.table),
    voters: {},
    boostAt: 0,
    boostTable: 0,
    ded: null,
  };
  item.voters[ctx.gid] = tableOrZero(ctx.table);
  state.queue.push(item);
  state.stats.proposals += 1;
  if (!opts.viaBoost) g.p.push(now);
  return { ok: true, msg: MSG.proposed, changed: true, item };
}

export function vote(state, ctx, id, on, now) {
  if (!state.active) return { ok: false, msg: MSG.notLive };
  guestRec(state, ctx.gid, now);
  const item = findItem(state, id);
  if (!item) return { ok: false, msg: MSG.notInQueue };
  const has = item.voters[ctx.gid] !== undefined;
  if (on) {
    if (has) return { ok: true, msg: MSG.voted, changed: false };
    item.voters[ctx.gid] = tableOrZero(ctx.table);
    return { ok: true, msg: MSG.voted, changed: true };
  }
  if (!has) return { ok: true, msg: MSG.unvoted, changed: false };
  delete item.voters[ctx.gid];
  return { ok: true, msg: MSG.unvoted, changed: true };
}

/**
 * Super Boost. req = { code, id? , song?, ded }.
 * Kod se troši tek kada sve provere prođu.
 */
export function boost(state, codeStore, ctx, req, now) {
  if (!state.active) return { ok: false, msg: MSG.notLive };
  const g = guestRec(state, ctx.gid, now);
  const block = boostBlockWait(state, ctx.gid, now);
  if (block > 0) return { ok: false, msg: `Previše pogrešnih pokušaja. Super Boost je blokiran još ${formatWait(block)}.`, waitMs: block };

  const code = normalizeCode(req.code);
  const entry = isValidCodeFormat(code) ? codeStore.codes[code] : null;
  if (!entry) {
    g.bad.push(now);
    const left = LIMITS.BAD_CODE_MAX - g.bad.length;
    if (left <= 0) {
      const w = boostBlockWait(state, ctx.gid, now);
      return { ok: false, msg: `Kod nije ispravan. Previše pogrešnih pokušaja, Super Boost je blokiran još ${formatWait(w)}.`, changed: true };
    }
    return { ok: false, msg: `${MSG.codeInvalid} Preostalo pokušaja: ${left}.`, changed: true };
  }
  if (entry.u) return { ok: false, msg: MSG.codeUsed };

  const table = tableOrZero(ctx.table);
  if (!dedicationAllowed(req.ded, table)) return { ok: false, msg: MSG.badDedication };

  let item = null;
  if (req.id) {
    item = findItem(state, req.id);
    if (!item) return { ok: false, msg: MSG.notInQueue };
  } else if (req.song) {
    item = findByKeys(state, songKeys(req.song));
    if (!item) {
      const r = proposeSong(state, ctx, req.song, now, { viaBoost: true });
      if (!r.ok) return r;
      item = r.item;
    }
  } else {
    return { ok: false, msg: MSG.badInput };
  }
  if (item.boostAt) return { ok: false, msg: MSG.alreadyBoosted };

  entry.u = now;
  entry.t = table || null;
  item.boostAt = now;
  item.boostTable = table;
  if (item.voters[ctx.gid] === undefined) item.voters[ctx.gid] = table;
  const text = dedicationText(req.ded, table);
  if (text) item.ded = { id: `d${item.id}-${now}`, text, table, status: 'pending', at: now };
  state.stats.boosts += 1;
  return { ok: true, msg: MSG.boosted, changed: true, codesChanged: true, item };
}

/** Jedinstvena tačka ulaza za proverene poruke gostiju (posle validateGuestMessage). */
export function applyGuestRequest(state, codeStore, ctx, msg, now) {
  switch (msg.t) {
    case 'propose': return proposeSong(state, ctx, msg.song, now);
    case 'vote': return vote(state, ctx, msg.id, msg.on, now);
    case 'boost': return boost(state, codeStore, ctx, msg, now);
    default: return { ok: false, msg: MSG.badInput };
  }
}

// ---------------------------------------------------------------------------
// Akcije DJ-a
// ---------------------------------------------------------------------------

function removeItem(state, id) {
  const idx = state.queue.findIndex((x) => x.id === id);
  if (idx === -1) return null;
  return state.queue.splice(idx, 1)[0];
}

/** Pušteno: pesma ide u „Sada svira” i u istoriju; stolovi dobijaju bodove. */
export function markPlayed(state, id, now) {
  const item = removeItem(state, id);
  if (!item) return null;
  for (const k of item.keys) state.played[k] = now;
  // Bodovi: svaki glasač +1 za svoj sto, predlagač +2.
  for (const gid of Object.keys(item.voters)) {
    if (gid === item.by) continue;
    const t = item.voters[gid];
    if (t) state.tables[t] = (state.tables[t] || 0) + 1;
  }
  if (item.byTable) state.tables[item.byTable] = (state.tables[item.byTable] || 0) + 2;
  state.nowPlaying = {
    id: item.id,
    artist: item.artist,
    title: item.title,
    cover: item.cover,
    at: now,
    boosted: item.boostAt > 0,
  };
  state.history.unshift({
    id: item.id,
    artist: item.artist,
    title: item.title,
    cover: item.cover,
    at: now,
    votes: voteCount(item),
    tables: itemTables(item),
    byTable: item.byTable,
    boosted: item.boostAt > 0,
  });
  if (state.history.length > LIMITS.HISTORY_MAX) state.history.length = LIMITS.HISTORY_MAX;
  return item;
}

/** Pušteno sa snimkom za „Poništi”. Vraća snimak ili null. */
export function playItem(state, id, now) {
  const item = findItem(state, id);
  if (!item) return null;
  const prevPlayed = {};
  for (const k of item.keys) prevPlayed[k] = Object.prototype.hasOwnProperty.call(state.played, k) ? state.played[k] : null;
  const snap = { item, prevNow: state.nowPlaying, prevPlayed, prevTables: Object.assign({}, state.tables) };
  markPlayed(state, id, now);
  return snap;
}

/** Vraća pesmu na listu, ali samo dok posle nje nije puštena druga. */
export function undoPlayed(state, snap) {
  if (!snap || !snap.item) return false;
  if (!state.history.length || state.history[0].id !== snap.item.id) return false;
  if (findByKeys(state, snap.item.keys)) return false;
  state.history.shift();
  state.nowPlaying = snap.prevNow || null;
  for (const k of Object.keys(snap.prevPlayed)) {
    if (snap.prevPlayed[k] === null) delete state.played[k];
    else state.played[k] = snap.prevPlayed[k];
  }
  state.tables = Object.assign({}, snap.prevTables);
  state.queue.push(snap.item);
  return true;
}

/** Odbij: pesma ne može ponovo do kraja večeri. Vraća snimak za „Poništi”. */
export function rejectItem(state, id, now) {
  const idx = state.queue.findIndex((x) => x.id === id);
  if (idx === -1) return null;
  const item = state.queue.splice(idx, 1)[0];
  for (const k of item.keys) state.rejected[k] = now;
  return { item, at: now };
}

export function undoReject(state, snap) {
  if (!snap || !snap.item) return false;
  for (const k of snap.item.keys) delete state.rejected[k];
  if (findByKeys(state, snap.item.keys)) return false;
  state.queue.push(snap.item);
  return true;
}

export function banSongItem(state, id) {
  const item = removeItem(state, id);
  if (!item) return null;
  state.banned.push({ type: 'song', label: `${item.artist} — ${item.title}`, keys: item.keys.slice() });
  return item;
}

export function banArtist(state, artist) {
  const norm = normalizeSongText(artist);
  if (!norm) return 0;
  if (!state.banned.some((b) => b.type === 'artist' && b.norm === norm)) {
    state.banned.push({ type: 'artist', label: String(artist).trim().slice(0, LIMITS.MAX_TEXT), norm });
  }
  const before = state.queue.length;
  state.queue = state.queue.filter((x) => normalizeSongText(x.artist) !== norm);
  return before - state.queue.length;
}

export function unban(state, index) {
  if (index < 0 || index >= state.banned.length) return false;
  state.banned.splice(index, 1);
  return true;
}

export function approveDedication(state, id, now) {
  const item = findItem(state, id);
  if (!item || !item.ded || item.ded.status !== 'pending') return false;
  item.ded.status = 'approved';
  const who = item.boostTable ? `Sto ${item.boostTable}` : 'Neko';
  state.tvDed.push({
    id: item.ded.id,
    head: `${who} je bacio Super Boost!`,
    text: item.ded.text,
    artist: item.artist,
    title: item.title,
    at: now,
  });
  if (state.tvDed.length > 20) state.tvDed.splice(0, state.tvDed.length - 20);
  return true;
}

export function rejectDedication(state, id) {
  const item = findItem(state, id);
  if (!item || !item.ded || item.ded.status !== 'pending') return false;
  item.ded.status = 'rejected';
  return true;
}

export function setPaused(state, paused) {
  state.paused = !!paused;
}

export function setMaxPerHour(state, n) {
  state.settings.maxPerHour = clampInt(n, LIMITS.MIN_PER_HOUR, LIMITS.MAX_PER_HOUR, LIMITS.DEFAULT_MAX_PER_HOUR);
}

export function setCooldown(state, min) {
  state.settings.cooldownMin = clampInt(min, LIMITS.MIN_COOLDOWN_MIN, LIMITS.MAX_COOLDOWN_MIN, LIMITS.DEFAULT_COOLDOWN_MIN);
}

// ---------------------------------------------------------------------------
// Takmičenje stolova i statistika
// ---------------------------------------------------------------------------

export function leaderboard(state, limit = LIMITS.LEADERBOARD) {
  return Object.keys(state.tables)
    .map((t) => [Number(t), state.tables[t]])
    .filter((x) => x[1] > 0)
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, limit);
}

export function sessionStats(state) {
  const top = leaderboard(state, 1)[0] || null;
  return {
    // Stanje sa servera nosi samo broj gostiju (guestsTotal), lokalno (demo) mapu gostiju.
    guests: typeof state.guestsTotal === 'number' ? state.guestsTotal : Object.keys(state.guests).length,
    proposals: state.stats.proposals,
    boosts: state.stats.boosts,
    played: state.history.length,
    topTable: top ? { table: top[0], points: top[1] } : null,
  };
}

/** Kraj nastupa: vraća arhivu i novo (neaktivno) stanje sa istim imenom i podešavanjima. */
export function endSession(state, now) {
  const archive = {
    name: state.name,
    startedAt: state.startedAt,
    endedAt: now,
    stats: sessionStats(state),
    history: state.history.map((h) => ({ artist: h.artist, title: h.title, at: h.at, votes: h.votes })),
  };
  const next = createState(state.name, state.settings);
  return { archive, next };
}

// ---------------------------------------------------------------------------
// Šta se šalje gostima i TV-u (malo, bez guestId-ja)
// ---------------------------------------------------------------------------

function publicItem(item) {
  const o = { i: item.id, a: item.artist, t: item.title, v: voteCount(item) };
  if (item.cover) o.c = item.cover;
  if (item.dz) o.z = item.dz;
  if (item.boostAt) o.b = 1;
  if (item.ded && item.ded.status === 'approved') o.d = item.ded.text;
  return o;
}

/** Poslednja dodata pesma (TV kratko javlja „Nova pesma na listi”). */
function lastAdded(queue) {
  let last = null;
  for (const it of queue) if (!last || it.at > last.at || (it.at === last.at && idNum(it.id) > idNum(last.id))) last = it;
  return last ? { i: last.id, a: last.artist, t: last.title } : null;
}

/**
 * Da li je pesma iz pretrage već na (javnoj) listi. Vraća { item, pos } ili null.
 * `q` su stavke iz publicState (a, t, z).
 */
export function queueMatch(q, song) {
  if (!Array.isArray(q) || !song) return null;
  const keys = songKeys(song);
  for (let i = 0; i < q.length; i++) {
    const it = q[i];
    if (!it) continue;
    const itKeys = songKeys({ id: it.z, artist: it.a, title: it.t });
    if (sharesKey(itKeys, keys)) return { item: it, pos: i + 1 };
  }
  return null;
}

/** Javno stanje. `role` = 'guest' ili 'tv' (TV dobija samo sledećih 5). */
export function publicState(state, now, role = 'guest') {
  const sorted = sortQueue(state.queue);
  const q = (role === 'tv' ? sorted.slice(0, LIMITS.TV_NEXT) : sorted).map(publicItem);
  let np = null;
  if (state.nowPlaying) {
    np = { i: state.nowPlaying.id, a: state.nowPlaying.artist, t: state.nowPlaying.title };
    if (state.nowPlaying.cover) np.c = state.nowPlaying.cover;
  }
  const out = {
    name: state.name,
    on: state.active ? 1 : 0,
    p: state.paused ? 1 : 0,
    np,
    q,
    n: state.queue.length,
    la: lastAdded(state.queue),
    tb: leaderboard(state),
    ded: state.tvDed.slice(-LIMITS.PUBLIC_DEDICATIONS).map((d) => ({ id: d.id, h: d.head, x: d.text, a: d.artist, t: d.title, at: d.at })),
    lim: { h: state.settings.maxPerHour, cd: state.settings.cooldownMin, max: LIMITS.MAX_QUEUE },
    now,
  };
  return out;
}

/** Lični podaci za jednog gosta: za šta je glasao, koliko predloga mu je ostalo. */
export function personalState(state, gid, now) {
  const votes = [];
  const mine = [];
  for (const item of state.queue) {
    if (item.voters[gid] !== undefined) votes.push(item.id);
    if (item.by === gid) mine.push(item.id);
  }
  return {
    votes,
    mine,
    left: proposalsLeft(state, gid, now),
    wait: proposalWait(state, gid, now),
    bb: boostBlockWait(state, gid, now),
  };
}

// ---------------------------------------------------------------------------
// Validacija poruka (HOST): tip, dužina, dozvoljena polja. Neispravno → null.
// ---------------------------------------------------------------------------

const BAD_CHARS_RE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g;

export function cleanText(v) {
  if (typeof v !== 'string') return null;
  if (v.length > LIMITS.MAX_TEXT * 4) return null;
  const s = v.replace(BAD_CHARS_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!s || s.length > LIMITS.MAX_TEXT) return null;
  return s;
}

function onlyKeys(obj, allowed) {
  for (const k of Object.keys(obj)) if (allowed.indexOf(k) === -1) return false;
  return true;
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

const RID_RE = /^[A-Za-z0-9]{1,24}$/;
const GID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const ITEM_ID_RE = /^q[0-9]{1,9}$/;
const MD5_RE = /^[0-9a-f]{32}$/;
const DED_IDS = DEDICATIONS.map((d) => d.id);

export function validateSong(raw) {
  if (!isPlainObject(raw) || !onlyKeys(raw, ['id', 'artist', 'title', 'cover'])) return null;
  const artist = cleanText(raw.artist);
  const title = cleanText(raw.title);
  if (!artist || !title) return null;
  const song = { artist, title };
  if (raw.id !== undefined) {
    if (!Number.isInteger(raw.id) || raw.id <= 0 || raw.id > 1e13) return null;
    song.id = raw.id;
  }
  if (raw.cover !== undefined) {
    if (typeof raw.cover !== 'string' || !MD5_RE.test(raw.cover)) return null;
    song.cover = raw.cover;
  }
  return song;
}

/** Proverava poruku od gosta ili TV-a. `role` je uloga veze (null pre pozdrava). */
export function validateGuestMessage(raw, role) {
  if (!isPlainObject(raw) || typeof raw.t !== 'string') return null;
  switch (raw.t) {
    case 'hello': {
      if (!onlyKeys(raw, ['t', 'gid', 'table', 'role'])) return null;
      if (raw.role !== 'guest' && raw.role !== 'tv') return null;
      if (raw.role === 'guest' && (typeof raw.gid !== 'string' || !GID_RE.test(raw.gid))) return null;
      if (raw.role === 'tv' && raw.gid !== undefined) return null;
      let table = null;
      if (raw.table !== undefined && raw.table !== null) {
        if (!Number.isInteger(raw.table) || raw.table < 1 || raw.table > LIMITS.MAX_TABLE) return null;
        table = raw.table;
      }
      return raw.role === 'guest' ? { t: 'hello', role: 'guest', gid: raw.gid, table } : { t: 'hello', role: 'tv' };
    }
    case 'ping':
      return onlyKeys(raw, ['t']) ? { t: 'ping' } : null;
    default:
      break;
  }
  // Ostalo smeju da šalju samo gosti (TV je read-only).
  if (role !== 'guest') return null;
  if (typeof raw.rid !== 'string' || !RID_RE.test(raw.rid)) return null;
  switch (raw.t) {
    case 'propose': {
      if (!onlyKeys(raw, ['t', 'rid', 'song'])) return null;
      const song = validateSong(raw.song);
      return song ? { t: 'propose', rid: raw.rid, song } : null;
    }
    case 'vote': {
      if (!onlyKeys(raw, ['t', 'rid', 'id', 'on'])) return null;
      if (typeof raw.id !== 'string' || !ITEM_ID_RE.test(raw.id) || typeof raw.on !== 'boolean') return null;
      return { t: 'vote', rid: raw.rid, id: raw.id, on: raw.on };
    }
    case 'boost': {
      if (!onlyKeys(raw, ['t', 'rid', 'code', 'id', 'song', 'ded'])) return null;
      if (typeof raw.code !== 'string' || raw.code.length > 20) return null;
      if (typeof raw.ded !== 'string' || DED_IDS.indexOf(raw.ded) === -1) return null;
      const hasId = raw.id !== undefined;
      const hasSong = raw.song !== undefined;
      if (hasId === hasSong) return null;
      const out = { t: 'boost', rid: raw.rid, code: raw.code, ded: raw.ded };
      if (hasId) {
        if (typeof raw.id !== 'string' || !ITEM_ID_RE.test(raw.id)) return null;
        out.id = raw.id;
      } else {
        const song = validateSong(raw.song);
        if (!song) return null;
        out.song = song;
      }
      return out;
    }
    default:
      return null;
  }
}

/** URL omota sa Deezer CDN-a iz md5 heša (gosti nikad ne šalju proizvoljan URL). */
export function coverUrl(md5, size = 56) {
  if (typeof md5 !== 'string' || !MD5_RE.test(md5)) return '';
  return `https://cdn-images.dzcdn.net/images/cover/${md5}/${size}x${size}-000000-80-0-0.jpg`;
}
