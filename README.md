# DJ Želje 🎧

QR lista želja za DJ nastupe u klubovima i kafićima. Gosti skeniraju QR kod na stolu, pretraže pesmu, predlože je i glasaju za tuđe predloge — bez instaliranja ičega. DJ na telefonu, tabletu ili laptopu vidi listu želja poređanu po prioritetu i dalje pušta muziku iz svog programa (VirtualDJ, Rekordbox, Serato). Aplikacija **ne pušta muziku**: DJ samo klikne **Pušteno** ili **Odbij**.

- **Sajt:** https://cheef30.github.io/dj-zelje/
- **Demo (jedan laptop, bez gostiju):** https://cheef30.github.io/dj-zelje/ → dugme **„Pogledaj demo”**
  (ili direktno: [DJ panel u demo režimu](https://cheef30.github.io/dj-zelje/dj.html?demo=1) + [TV u demo režimu](https://cheef30.github.io/dj-zelje/tv.html?demo=1))
- **DJ panel:** https://cheef30.github.io/dj-zelje/dj.html

Ovo je MVP za pilot i demonstraciju: nema servera ni baze, sve radi kao statičan sajt na GitHub Pages.

## Šta sve ume

- **Gosti** (telefon): pretraga pesama (Deezer) koja odmah pokaže ako je pesma već na listi, predlog, glas (vidi se odmah i može da se povuče), oznaka „tvoj predlog”, obaveštenje i vibracija kad DJ pusti tvoju pesmu, ručni unos ako pretraga ne nađe pesmu, takmičenje stolova.
- **Super Boost:** konobar naplati boost, ukuca ga na fiskalni račun i gostu da jednokratni kod. Gost unese kod i pesma skače na vrh, uz posvetu iz gotovih šablona („Za sto 5 🍻”, „Za slavljenika 🎂”…). Posveta ide na TV tek kad je DJ odobri. Aplikacija **ne obrađuje plaćanje**, samo proverava kodove.
- **DJ panel:** lista po prioritetu (boost → broj glasova → ko je ranije predložio), krupna dugmad **Pušteno** i **Odbij** (oba sa „Poništi” 5 sekundi), prečice na tastaturi (`Enter` = Pušteno za prvu pesmu, `P` = pauza), broj novih pesama i posveta u nazivu taba, pauza predloga, zabrana izvođača ili pesme do kraja večeri, podešavanje limita, statistika večeri i „sto večeri”.
- **TV ekran:** šta svira, sledećih 5 pesama, tabela stolova, kratko „Nova pesma na listi”, animacija odobrenih posveta i QR kod „Skeniraj i predloži pesmu” (preko pola ekrana dok je lista prazna).
- **Štampa:** kartice sa QR kodovima za stolove (A6 ili 4 na A4) i listići sa boost kodovima za šank.
- **Pravila:** najviše 2 predloga po telefonu na sat (podesivo), ista pesma ne može ponovo 60 minuta posle puštanja (podesivo 30–120), odbijena pesma ne može ponovo te večeri, najviše 40 pesama na listi, filter psovki (latinica, ćirilica, bez kvačica, zamene tipa `0→o`, `@→a`).

## Uputstvo za DJ-a (5 koraka)

1. Na tabletu ili laptopu (može i telefon, na punjaču) otvori **https://cheef30.github.io/dj-zelje/dj.html**.
2. Upiši ime nastupa ili lokala (npr. „Pab Sidro – DJ Marko”) i klikni **„Počni nastup”**.
3. U gornjoj traci klikni **„QR kartice”**, odštampaj kartice i stavi ih na stolove. Po želji otvori **„TV ekran”** na televizoru u lokalu (dugme „Ceo ekran”).
4. Kad pustiš pesmu iz svog programa, klikni **Pušteno**. Pesme koje ne želiš skloni sa **Odbij**. Posvetu pusti na TV dugmetom **„Prikaži na TV-u”**.
5. Na kraju večeri klikni **„Završi nastup”** (dno desne kolone). Gosti vide „DJ trenutno ne nastupa”, a lista se arhivira.

Drži DJ ekran otvoren i uređaj na punjaču. Panel traži od pregledača da ne gasi ekran (Wake Lock). Ako pregledač to ne dozvoli, u gornjoj traci piše „Ekran može da se ugasi”; tada isključi automatsko zaključavanje ekrana. Ako se tab ugasi ili ode u pozadinu, gosti ne mogu da šalju predloge dok se ne vrati.

Odštampani QR kodovi **važe i sledećih večeri**: adresa nastupa se pravi jednom i pamti u pregledaču. Ako promeniš ime nastupa ili obrišeš podatke pregledača, adresa se menja i treba odštampati nove kartice. Panel upozori na to čim počneš da kucaš novo ime.

## Štampa QR kodova i boost kodova

- **QR kodovi za stolove:** u DJ panelu klikni **„QR kartice”**, upiši od kog do kog stola (1–50), izaberi format (**4 kartice na A4** ili **A6, jedna po strani**), klikni **„Napravi”** pa **„Štampaj”**. Svaka kartica vodi gosta direktno na nastup, sa već upisanim brojem stola. Pre štampe skeniraj jednu karticu telefonom da proveriš.
- **Boost kodovi:** u odeljku **„Boost kodovi”** klikni **„Napravi 20 kodova”**, pa **„Štampaj”** i iseci listiće za šank. Kod ima 6 znakova bez lako zamenljivih slova (nema 0/O ni 1/I/L), važi samo jednom i ostaje važeći i na sledećim nastupima dok ga ne obrišeš („Obriši sve kodove”). Panel pokazuje koliko je kodova još slobodno. Posle 5 pogrešnih pokušaja u 10 minuta gostu se boost privremeno blokira.

## Poznata ograničenja MVP-a

- **Stanje živi kod DJ-a.** Lista, glasovi, istorija i kodovi čuvaju se samo u pregledaču DJ-a (localStorage). Ako DJ obriše podatke pregledača ili pređe na drugi uređaj, lista i kodovi se ne prenose. Ako pregledač ne dozvoljava čuvanje (npr. Safari privatni režim), panel to javi i radi iz memorije, ali se sve gubi pri osvežavanju.
- **Privatni (incognito) prozor zaobilazi limit predloga**, jer je identitet gosta nasumičan ID u pregledaču. Takođe, broj stola dolazi iz linka i ne proverava se.
- **WebRTC na nekim mrežama ne prolazi** (neke mobilne mreže, strog NAT, VPN). Gost tada posle 15 s vidi poruku „Ne mogu da se povežem. Probaj preko WiFi-ja lokala ili isključi VPN.” Koristi se javni besplatni PeerJS server za signalizaciju i javni PeerJS TURN, bez garancije dostupnosti.
- **Nema pravog plaćanja.** Boost naplaćuje konobar na kasi; aplikacija samo proverava jednokratne kodove.
- DJ panel radi dok je tab otvoren. Kad je tab u pozadini ili je ekran ugašen, mobilni pregledači prekidaju veze.
- Pretraga koristi javni Deezer API (preko JSONP-a, jer Deezer ne šalje CORS zaglavlja). Deezer ograničava broj zahteva po IP adresi, pa na jednom WiFi-ju sa mnogo gostiju pretraga povremeno može da ne odgovori; tada radi ručni unos. Deezer pri pretrazi postavlja svoje kolačiće.
- Filter psovki proverava sve predloge (i iz pretrage), pa pesme sa psovkom u nazivu ne mogu da se predlože.

## Plan za sledeću fazu

- **Supabase Realtime** (ili sličan servis) umesto direktnih WebRTC veza: stanje na serveru, rad iza svakog NAT-a i VPN-a, DJ može da promeni uređaj usred nastupa.
- **Sopstveni TURN server** (npr. coturn) i/ili sopstveni PeerServer — menja se samo `js/config.js`.
- **Nalozi za DJ-eve:** trajni linkovi nastupa, više lokala, istorija i statistika po lokalu, upravljanje boost kodovima sa više uređaja (šank + DJ).

## Tehnički pregled

- Čist HTML, CSS i JavaScript (ES moduli), **bez build koraka**. Spoljne biblioteke idu sa jsdelivr CDN-a sa zaključanom verzijom i SRI hešom: `peerjs@1.5.5`, `qrcode-generator@2.0.4`.
- Font je **Sofia Sans** i **Sofia Sans Extra Condensed** (SIL Open Font License, `fonts/OFL.txt`), preuzet iz `@fontsource-variable/*@5.3.0` i smešten u repo (`fonts/`), bez Google servera. Ikonice su jedan SVG sprite (`icons.svg`).
- **DJ panel je PeerJS „host”** i jedini izvor istine. Gosti i TV šalju zahteve; host ih proverava (tip, dužina, dozvoljena polja, najviše 10 poruka u 10 s po vezi, limiti po satu hosta) i šalje svima stanje, grupisano najviše jednom u 300 ms. Klijent ništa ne menja lokalno pre potvrde hosta.
- Nikad se ne koristi `innerHTML`; sve što dolazi od gostiju ili API-ja prikazuje se kao tekst. Gostima i TV-u se nikad ne šalje ID gosta, samo broj stola.

```
index.html      početna („Ja sam DJ”, „Pogledaj demo”)
dj.html         DJ panel (host); dj.html?demo=1 je demo
g.html          ekran za gosta (?id=<peerId>&sto=<broj>)
tv.html         TV ekran (?id=<peerId>, ili ?demo=1)
qr.html         kartice sa QR kodovima za stolove
kodovi.html     listići sa boost kodovima za štampu
js/config.js    PeerJS/ICE podešavanja, CDN verzije, vremena
js/logic.js     čista logika (sortiranje, limiti, kodovi, psovke, validacija)
js/net.js       PeerJS omotač (host, klijent, ponovno povezivanje)
js/host.js      stanje DJ-a, čuvanje, slanje
js/search.js    Deezer pretraga (JSONP)
js/ui-*.js      logika pojedinačnih ekrana
css/style.css   ceo izgled (tokeni boja, tipografija, ekrani, štampa)
fonts/          Sofia Sans (woff2) i licenca
icons.svg       SVG ikonice
tests/          unit testovi i end-to-end test
```

### Testovi

```bash
node --test                       # unit testovi za js/logic.js (bez dodatnih paketa)

npm install                       # samo za end-to-end test (Playwright)
npx playwright install chromium
python -m http.server 8080        # u drugom terminalu
node tests/e2e.mjs                # ceo tok: DJ + 3 gosta + TV, 30 veza, prekidi, demo…
BASE_URL=https://cheef30.github.io/dj-zelje/ node tests/e2e.mjs   # isto, na objavljenom sajtu
```
