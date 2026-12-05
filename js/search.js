// js/search.js — pretraga pesama preko Deezer API-ja.
// Deezer NE šalje CORS zaglavlja, pa se koristi JSONP (dinamički <script> tag).
import { SEARCH } from './config.js';
import { cleanText, LIMITS } from './logic.js';

let counter = 0;
const MD5_RE = /^[0-9a-f]{32}$/;

function clip(s) {
  const c = cleanText(typeof s === 'string' ? s.slice(0, LIMITS.MAX_TEXT * 2) : '');
  if (!c) return '';
  return c.length > LIMITS.MAX_TEXT ? c.slice(0, LIMITS.MAX_TEXT).trim() : c;
}

function mapResults(list) {
  const out = [];
  const seen = {};
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = Number(item.id);
    const artist = clip(item.artist && item.artist.name);
    const title = clip(item.title);
    if (!artist || !title || !Number.isInteger(id) || id <= 0) continue;
    const dedupe = `${artist.toLowerCase()}|${title.toLowerCase()}`;
    if (seen[dedupe]) continue;
    seen[dedupe] = true;
    const md5 = typeof item.md5_image === 'string' && MD5_RE.test(item.md5_image)
      ? item.md5_image
      : item.album && typeof item.album.md5_image === 'string' && MD5_RE.test(item.album.md5_image)
        ? item.album.md5_image
        : '';
    const song = { id, artist, title };
    if (md5) song.cover = md5;
    out.push(song);
    if (out.length >= SEARCH.limit) break;
  }
  return out;
}

/**
 * Jedan JSONP zahtev. Jedinstveno ime callback-a, timeout 6 s, brisanje
 * script taga i callback-a posle odgovora ili greške.
 */
export function deezerSearch(query) {
  return new Promise((resolve, reject) => {
    counter += 1;
    const cb = `__djzDeezer${Date.now().toString(36)}${counter}`;
    const script = document.createElement('script');
    let done = false;
    let timer = null;

    const cleanup = (late) => {
      clearTimeout(timer);
      if (script.parentNode) script.parentNode.removeChild(script);
      if (late) {
        // Odgovor može da stigne i posle isteka vremena: callback ostaje kao prazna
        // funkcija (da ne bi bilo greške u konzoli) i briše se sam ili posle 60 s.
        window[cb] = function lateNoop() {
          try { delete window[cb]; } catch (e) { window[cb] = undefined; }
        };
        setTimeout(() => {
          try { delete window[cb]; } catch (e) { window[cb] = undefined; }
        }, 60000);
      } else {
        try { delete window[cb]; } catch (e) { window[cb] = undefined; }
      }
    };

    window[cb] = (data) => {
      if (done) return;
      done = true;
      cleanup(false);
      if (data && Array.isArray(data.data)) resolve(mapResults(data.data));
      else reject(new Error('Pretraga trenutno ne radi.'));
    };
    script.onerror = () => {
      if (done) return;
      done = true;
      cleanup(true);
      reject(new Error('Pretraga trenutno ne radi.'));
    };
    timer = setTimeout(() => {
      if (done) return;
      done = true;
      cleanup(true);
      reject(new Error('Pretraga ne odgovara.'));
    }, SEARCH.timeout);

    // Upit se šalje onakav kakav je (Deezer bolje radi sa originalnim unosom).
    const q = encodeURIComponent(query);
    script.src = `${SEARCH.endpoint}?q=${q}&limit=${SEARCH.limit + 6}&output=jsonp&callback=${cb}`;
    script.async = true;
    document.head.appendChild(script);
  });
}

/**
 * Pretraga dok gost kuca: debounce 350 ms, minimum 2 znaka, zastareli odgovori se odbacuju.
 * onState(state, results, error): state = 'idle' | 'loading' | 'results' | 'empty' | 'error'
 */
export function createLiveSearch(onState, searchFn = deezerSearch) {
  let timer = null;
  let seq = 0;
  return {
    input(raw) {
      const q = String(raw || '').trim();
      clearTimeout(timer);
      const my = ++seq;
      if (q.length < SEARCH.minChars) {
        onState('idle', []);
        return;
      }
      timer = setTimeout(() => {
        onState('loading', []);
        searchFn(q).then(
          (results) => {
            if (my !== seq) return; // zastareo odgovor
            onState(results.length ? 'results' : 'empty', results);
          },
          (err) => {
            if (my !== seq) return;
            onState('error', [], err);
          },
        );
      }, SEARCH.debounce);
    },
    reset() {
      clearTimeout(timer);
      seq++;
      onState('idle', []);
    },
  };
}
