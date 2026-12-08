# DJ Želje 🎧

QR lista želja za DJ nastupe u klubovima i kafićima. Gosti skeniraju QR kod na stolu, pretraže pesmu, predlože je i glasaju za tuđe predloge — bez instaliranja ičega. DJ na telefonu, tabletu ili laptopu vidi listu želja poređanu po prioritetu i dalje pušta muziku iz svog programa (VirtualDJ, Rekordbox, Serato). Aplikacija **ne pušta muziku**: DJ samo klikne **Pušteno** ili **Odbij**.

- **Sajt:** https://dj-zelje.vercel.app/
- **Demo (jedan laptop, bez gostiju):** https://dj-zelje.vercel.app/ → dugme **„Pogledaj demo”**
  (ili direktno: [DJ panel u demo režimu](https://dj-zelje.vercel.app/dj.html?demo=1) + [TV u demo režimu](https://dj-zelje.vercel.app/tv.html?demo=1))
- **DJ panel:** https://dj-zelje.vercel.app/dj.html

Ovo je MVP za pilot i demonstraciju. Sajt je statičan (Vercel), a veza između DJ-a, gostiju i TV-a ide preko Supabase-a (baza + Realtime). Stara adresa na GitHub Pages automatski prebacuje na novu.

## Šta sve ume

- **Gosti** (telefon): pretraga pesama (Deezer) koja odmah pokaže ako je pesma već na listi, predlog, glas (vidi se odmah i može da se povuče), oznaka „tvoj predlog”, obaveštenje i vibracija kad DJ pusti tvoju pesmu, ručni unos ako pretraga ne nađe pesmu, takmičenje stolova.
- **Super Boost:** konobar naplati boost, ukuca ga na fiskalni račun i gostu da jednokratni kod. Gost unese kod i pesma skače na vrh, uz posvetu iz gotovih šablona („Za sto 5 🍻”, „Za slavljenika 🎂”…). Posveta ide na TV tek kad je DJ odobri. Aplikacija **ne obrađuje plaćanje**, samo proverava kodove.
- **DJ panel:** lista po prioritetu (boost → broj glasova → ko je ranije predložio), krupna dugmad **Pušteno** i **Odbij** (oba sa „Poništi” 5 sekundi), prečice na tastaturi (`Enter` = Pušteno za prvu pesmu, `P` = pauza), broj novih pesama i posveta u nazivu taba, pauza predloga, zabrana izvođača ili pesme do kraja večeri, podešavanje limita, statistika večeri i „sto večeri”.
- **TV ekran:** šta svira, sledećih 5 pesama, tabela stolova, kratko „Nova pesma na listi”, animacija odobrenih posveta i QR kod „Skeniraj i predloži pesmu” (preko pola ekrana dok je lista prazna).
- **Štampa:** kartice sa QR kodovima za stolove (A6 ili 4 na A4) i listići sa boost kodovima za šank.
- **Pravila:** najviše 2 predloga po telefonu na sat (podesivo), ista pesma ne može ponovo 60 minuta posle puštanja (podesivo 30–120), odbijena pesma ne može ponovo te večeri, najviše 40 pesama na listi, filter psovki (latinica, ćirilica, bez kvačica, zamene tipa `0→o`, `@→a`).

## Uputstvo za DJ-a (5 koraka)

1. Na tabletu ili laptopu (može i telefon, na punjaču) otvori **https://dj-zelje.vercel.app/dj.html**. Na prvi dodir ekran prelazi preko celog ekrana (osim na iPhone-u, gde to Safari ne dozvoljava).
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

- **DJ panel je sudija.** Predlozi i glasovi se obrađuju samo dok je DJ panel otvoren. Gosti i TV i dalje vide poslednju listu (čuva se na serveru), a kad je panel zatvoren vide „DJ panel nije na vezi”. Kad je tab u pozadini ili je ekran ugašen, mobilni pregledači prekidaju vezu.
- **Lista, istorija i kodovi žive kod DJ-a** (localStorage). Nastup je vezan za pregledač u kom je pokrenut: isti nastup otvoren na drugom uređaju dobija poruku „Nastup je otvoren negde drugde”. Ako pregledač ne dozvoljava čuvanje (npr. Safari privatni režim), panel to javi i radi iz memorije.
- **Besplatni Supabase plan:** do 200 istovremenih Realtime veza i 2 miliona poruka mesečno ([limiti](https://supabase.com/docs/guides/realtime/limits)), dovoljno za jedan do dva lokala istovremeno. Projekat se pauzira posle 7 dana bez saobraćaja; GitHub Action (`.github/workflows/supabase-keepalive.yml`) ga dva puta nedeljno „pinguje”.
- **Gosti su anonimni korisnici** (Supabase anonimna prijava). Privatni (incognito) prozor dobija novi identitet i tako zaobilazi limit predloga. Broj stola dolazi iz linka i ne proverava se.
- **Ceo ekran** se uključuje na prvi dodir (Fullscreen API). iPhone Safari to ne podržava; tamo pomaže „Dodaj na početni ekran”.
- **QR kartice odštampane dok je sajt bio na github.io treba odštampati ponovo.** Stara adresa prebacuje na novu, ali DJ na novoj adresi dobija novi ID nastupa (podaci pregledača se ne prenose između domena), pa stare kartice vode na nastup koji više ne postoji.
- **Nema pravog plaćanja.** Boost naplaćuje konobar na kasi; aplikacija samo proverava jednokratne kodove.
- Pretraga koristi javni Deezer API (preko JSONP-a, jer Deezer ne šalje CORS zaglavlja). Deezer ograničava broj zahteva po IP adresi, pa na jednom WiFi-ju sa mnogo gostiju pretraga povremeno može da ne odgovori; tada radi ručni unos. Deezer pri pretrazi postavlja svoje kolačiće.
- Filter psovki proverava sve predloge (i iz pretrage), pa pesme sa psovkom u nazivu ne mogu da se predlože.

## Plan za sledeću fazu

- **Logika na serveru** (Supabase Edge Function ili Postgres funkcije): predlozi rade i kad je DJ panel zatvoren, DJ može da promeni uređaj usred nastupa.
- **Nalozi za DJ-eve:** trajni linkovi nastupa, više lokala, istorija i statistika po lokalu, upravljanje boost kodovima sa više uređaja (šank + DJ).

## Tehnički pregled

- Čist HTML, CSS i JavaScript (ES moduli), **bez build koraka**. Spoljne biblioteke idu sa jsdelivr CDN-a sa zaključanom verzijom i SRI hešom: `@supabase/supabase-js@2.120.0`, `qrcode-generator@2.0.4`. Vercel služi fajlove onakve kakvi jesu (`vercel.json`: CSP i sigurnosna zaglavlja).
- Font je **Sofia Sans** i **Sofia Sans Extra Condensed** (SIL Open Font License, `fonts/OFL.txt`), preuzet iz `@fontsource-variable/*@5.3.0` i smešten u repo (`fonts/`), bez Google servera. Ikonice su jedan SVG sprite (`icons.svg`).
- **DJ panel je „host”** i jedini izvor istine (`js/logic.js`). Svi se anonimno prijave na Supabase. Gost upiše zahtev u tabelu `requests`; DJ ga dobija preko Realtime-a (`postgres_changes`), proveri (tip, dužina, dozvoljena polja, učestalost po gostu, limiti po satu) i odgovori upisom u isti red, koji gost dobija preko Realtime-a. Javno stanje (lista, stolovi, „sada svira”) DJ upisuje u `sessions.pub`, najviše jednom u sekundi; gosti i TV ga dobijaju odmah. Prisustvo DJ panela (Realtime Presence) govori klijentima da li je DJ na vezi.
- **Zaštita u bazi** (`supabase/migrations/`): RLS (gost vidi samo svoje zahteve, samo vlasnik nastupa menja nastup i odgovara), okidači (najviše 20 zahteva u 10 s po gostu, odgovor je jedino što sme da se izmeni), samo vlasnik nastupa može da se predstavi kao DJ u Presence-u, `pg_cron` svakog jutra briše stare zahteve i anonimne korisnike.
- Nikad se ne koristi `innerHTML`; sve što dolazi od gostiju ili API-ja prikazuje se kao tekst. Gostima i TV-u se nikad ne šalje ID gosta, samo broj stola.

```
index.html      početna („Ja sam DJ”, „Pogledaj demo”)
dj.html         DJ panel (host); dj.html?demo=1 je demo
g.html          ekran za gosta (?id=<idNastupa>&sto=<broj>)
tv.html         TV ekran (?id=<idNastupa>, ili ?demo=1)
qr.html         kartice sa QR kodovima za stolove
kodovi.html     listići sa boost kodovima za štampu
js/config.js    Supabase adresa i javni ključ, CDN verzije, vremena
js/logic.js     čista logika (sortiranje, limiti, kodovi, psovke, validacija)
js/net.js       Supabase veza (host, klijent, ponovno povezivanje)
js/host.js      stanje DJ-a, čuvanje, slanje
js/search.js    Deezer pretraga (JSONP)
js/fullscreen.js ceo ekran na prvi dodir
js/ui-*.js      logika pojedinačnih ekrana
css/style.css   ceo izgled (tokeni boja, tipografija, ekrani, štampa)
fonts/          Sofia Sans (woff2) i licenca
icons.svg       SVG ikonice
manifest.webmanifest  „Dodaj na početni ekran” (preko celog ekrana)
vercel.json     zaglavlja za Vercel (CSP, keširanje fontova)
supabase/       SQL migracije (tabele, RLS, okidači, cron)
tests/          unit testovi i end-to-end test
```

Javni (publishable) ključ u `js/config.js` sme da bude javan: sve što anonimni korisnik sme da uradi ograničavaju RLS pravila u bazi. Tajni ključevi i pristupni token stoje samo u `.env.local`, koji se ne commituje. Nova migracija se primenjuje preko SQL editora u Supabase-u (ili Management API-ja).

### Testovi

```bash
node --test                       # unit testovi za js/logic.js (bez dodatnih paketa)

npm install                       # samo za end-to-end test (Playwright)
npx playwright install chromium
python -m http.server 8080        # u drugom terminalu
node tests/e2e.mjs                # ceo tok na pravom Supabase-u: DJ + 3 gosta + TV, 30 gostiju, prekidi, demo…
BASE_URL=https://dj-zelje.vercel.app/ node tests/e2e.mjs   # isto, na objavljenom sajtu
```
