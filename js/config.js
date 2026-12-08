// js/config.js — sva mrežna podešavanja na jednom mestu.

// Supabase projekat. Ključ je javni („publishable”): sme da stoji u kodu, a šta ko sme
// da radi određuju pravila pristupa u bazi (supabase/migrations).
export const SUPABASE = Object.freeze({
  url: 'https://ubkfduynclshvlumpafg.supabase.co',
  key: 'sb_publishable_Wq6koI8dtIVdPnD69U5w2A_-e7xtYz9',
});

// Spoljne biblioteke: jsdelivr, zaključana verzija + SRI heš (proveren pri izradi).
export const LIBS = Object.freeze({
  supabase: {
    name: 'Supabase',
    url: 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js',
    integrity: 'sha384-52qrr4g2otI6DO3GY9aVkrMvpcIQmZsUFXzMF3SqV/x7cWDxfdXmNBaNj1lio1MV',
    global: 'supabase',
  },
  qrcode: {
    name: 'QR generator',
    url: 'https://cdn.jsdelivr.net/npm/qrcode-generator@2.0.4/dist/qrcode.js',
    integrity: 'sha384-e9EFD6BGC90bkW9aDV5xbbBfzwN7G8YImHao2lfLVKV/hPB0E0go+H3I64h7oHtA',
    global: 'qrcode',
  },
});

// Vremena (ms).
export const NET = Object.freeze({
  broadcastThrottle: 1000,   // DJ objavljuje listu najviše jednom u sekundi (besplatan Realtime: 100 poruka/s)
  requestTimeout: 8000,      // gost čeka odgovor DJ-a najviše 8 s
  helloEvery: 120000,        // gost i TV se javljaju na 2 min (brojanje gostiju, osvežavanje limita)
  peopleWindow: 300000,      // gost se broji kao prisutan 5 min posle poslednjeg javljanja
  hostGrace: 4000,           // koliko klijent čeka na prisustvo DJ-a posle povezivanja
  backlogWindow: 120000,     // DJ posle povratka obrađuje neodgovorene zahteve do 2 min stare
  serverBackoff: [2000, 4000, 8000, 15000, 30000],
});

// Pretraga pesama.
export const SEARCH = Object.freeze({
  endpoint: 'https://api.deezer.com/search',
  limit: 8,
  timeout: 6000,
  debounce: 350,
  minChars: 2,
});
