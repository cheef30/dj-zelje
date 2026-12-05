// js/config.js — sva mrežna podešavanja na jednom mestu.
// Za sopstveni PeerServer ili TURN server menja se SAMO ovaj fajl.

// Spoljne biblioteke: jsdelivr, zaključana verzija + SRI heš (proveren pri izradi).
export const LIBS = Object.freeze({
  peerjs: {
    name: 'PeerJS',
    url: 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js',
    integrity: 'sha384-x0YgkOr/3UOZP2CRDxGW9e0Q+2Qjyr3uJrm4xU32Y7ZCNAo7Cc7bjhrZMi/dwczu',
    global: 'Peer',
  },
  qrcode: {
    name: 'QR generator',
    url: 'https://cdn.jsdelivr.net/npm/qrcode-generator@2.0.4/dist/qrcode.js',
    integrity: 'sha384-e9EFD6BGC90bkW9aDV5xbbBfzwN7G8YImHao2lfLVKV/hPB0E0go+H3I64h7oHtA',
    global: 'qrcode',
  },
});

// PeerJS signalizacija: javni besplatni server (koristi se SAMO za uspostavljanje veze).
// Za sopstveni server: promeni host/port/path/key/secure.
export const PEER_OPTIONS = Object.freeze({
  host: '0.peerjs.com',
  port: 443,
  path: '/',
  secure: true,
  key: 'peerjs',
  debug: 0,
  pingInterval: 5000,
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      // Javni PeerJS TURN (isti kao podrazumevani u PeerJS-u, bez garancije dostupnosti).
      // Sledeća faza: sopstveni TURN server (npr. coturn) — dodaj ga ovde.
      {
        urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'],
        username: 'peerjs',
        credential: 'peerjsp',
      },
    ],
    sdpSemantics: 'unified-plan',
  },
});

// Vremena (ms) za vezu.
export const NET = Object.freeze({
  hostHeartbeat: 5000,      // host šalje „hb” svima ako ništa drugo nije poslao
  clientPing: 5000,         // gost/TV šalje „ping”
  clientSilenceLimit: 15000, // gost: ako 15 s ništa ne stigne od hosta → veza je mrtva
  hostSilenceLimit: 20000,   // host: ako 20 s ništa ne stigne od gosta → zatvori vezu
  helloTimeout: 10000,       // host: veza mora da se predstavi u roku od 10 s
  connectTimeout: 15000,     // gost: posle 15 s neuspeha → poruka o WiFi-ju/VPN-u
  notLiveRetry: 20000,       // DJ ne nastupa → proveri ponovo na 20 s
  guestBackoff: [1000, 2000, 4000, 8000, 15000],
  tvBackoff: [1000, 2000, 4000, 8000, 15000, 30000],
  serverBackoff: [2000, 4000, 8000, 15000, 30000],
  idTakenRetry: 3000,        // ID zauzet posle osvežavanja: pokušaj na 3 s…
  idTakenMax: 60000,         // …najduže 60 s
  broadcastThrottle: 300,    // promene se šalju najviše jednom u 300 ms
  requestTimeout: 8000,      // gost čeka odgovor hosta najviše 8 s
});

// Pretraga pesama.
export const SEARCH = Object.freeze({
  endpoint: 'https://api.deezer.com/search',
  limit: 8,
  timeout: 6000,
  debounce: 350,
  minChars: 2,
});
