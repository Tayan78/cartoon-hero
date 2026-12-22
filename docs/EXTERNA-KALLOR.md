# Blocket och Vinted till Inköparen

Arbetsordern "koppla Blocket och Vinted till Inköparen" levereras i tre PR:er. **PR 1 är en lokal
testkedja.** Den hämtar ingenting från nätet, skickar inga riktiga notiser och är inte inkopplad i
appen, workern eller databasen. Traderas bevakning är oförändrad.

## Prova

```
npm run inkop:demo
```

Spelar upp två syntetiska sidor per källa: tyst baslinje, ny träff, prissänkning, omkörning utan
dubbletter, simulerad notis, märkning och en fil med korten i mobilbredd.

Egna eller tillåtna underlag och manuella kort (sparas i `.inkop/`, som Git ignorerar):

```
node collector/cli.js import vinted underlag.json
node collector/cli.js import blocket sida.html --url "<adressen sidan sparades från>"
node collector/cli.js add <annonslänk> "Min rubrik" 350
node collector/cli.js list
```

`--url` kontrolleras men hämtas aldrig. Prototypernas JSON-filer går att importera direkt.

## Åtkomst

Blocket kräver skriftligt tillstånd för automatiserad användning, och Vinted förbjuder externa
verktyg utan tillåtelse. Inget tillstånd är visat. Därför finns ingen kod för nätåtkomst i PR 1
(ett test bevakar det). Utan tillstånd gäller import och manuella kort. Se även `AFFAR.md`.

## Delar

| Fil | Ansvar |
| --- | --- |
| `lib/external/contract.js` | Formatet: validering, nyckel (`vinted:123`), länk, belopp i öre |
| `lib/external/assess.js` | Innehåll och prisgrund. Använder textreglerna i `lib/lotscout.js` |
| `lib/external/compare.js` | Nytt sedan sist, händelser, kö, märkning, manuella kort |
| `lib/external/alert.js` | Notisbeslut med skäl, text och utskickskö |
| `lib/external/view.js` | Vad kortet visar. Bedömningen följer med först efter märkning |
| `collector/` | HTML-tolkar, sidkontroll, lokal lagring med lås, körning och kommandon |

`lib/external/` saknar beroenden och ska köras i workern i PR 2. HTML-tolkningen (`parse5`) hör till
insamlaren och kommer aldrig in i worker-bygget. `lib/lotscout.js` har fått en ny ingång,
`classifyText(rubrik, text)`. `classify(item)` anropar den och ger samma svar som förut.

## Regler

- **Lägen:** `off` (standard), `import`, `shadow`, `live`. Bara `live` med notiser på kan skicka.
- **Baslinje:** första kompletta körningen per sökning och filterversion är tyst.
- **Ofullständig sida:** ett enda oläsbart kort, tom sida, fel sortering eller filter, eller pris som
  saknas på de flesta kort gör att körningen inte sparas. Orsaken syns i `health`.
- **429** pausar enligt `Retry-After`. **403, inloggning, verifiering eller fel adress** stoppar källan
  tills någon startar den igen.
- **Händelser:** `NEW_TO_US`, `PRICE_ADDED`, `PRICE_DROP` (Blocket), `SEK_DROP` (Vinted),
  `TITLE_CHANGED`. Bara `NEW_TO_US` kan ge notis.
- **Vinted och kursen:** prisändringar under 3 % räknas inte. Jämförelsen görs mot det sparade
  priset, så att många små steg ändå upptäcks. Det visade priset kan därför skilja upp till 3 %.
- **Uppsamlade annonser:** ingen notis om det gått över en timme sedan förra kompletta körningen,
  eller om inget ordinarie kort överlappar förra sidan (möjlig lucka).
- **Notis kräver** nivån "Granska först", känt pris högst 500 kr (varupriset), ingen oklar prisgrund,
  ingen betald placering och högst 5 per timme och källa. Alla skäl till utebliven notis räknas.
- **Leverans:** läget sparas före och efter varje utskick. Avbryts det däremellan blir statusen
  `osaker` och notisen skickas inte om. Exakt en leverans kan inte garanteras.
- **Bilder:** bildlänkar avvisas i version 1 av formatet, tills det är klart vad åtkomsten medger.

## Avvikelser mot prototyperna

- Python och hårdkodade reguljära uttryck är ersatta av Node och en HTML-tolk som följer webbläsarens
  regler. Klassificeraren är inte kopierad, utan den i repot används.
- Blocket: "Kan skickas" och "Betald placering" läses som egna etiketter. Prototypen letade i hela
  kortets text och kunde luras av rubriken. `50 kr/st` blir styckpris i stället för okänt pris.
- Blocket: priset lagras i öre. Taket är 500 kr. Prototypens rörliga gräns (30 kr per häst, 70 kr per
  ryttare) är inte med, eftersom arbetsordern vill jämföra med märkningarna först.
- Vinted: belopp med tusentalsavgränsare, flera hänvisningar i `aria-labelledby` och bild-alt som
  reserv stöds. Svenska etiketter finns som antagande.
- Vinted: "paket" för högst 50 kr, oklart pris och svaga partisignaler hamnar i "Kolla bild".
- Säljarens numrering ("setti 2") räknas aldrig som antal.
- Fler händelser kan registreras samtidigt (till exempel nytt pris och ny rubrik).

## Kvar

- **PR 2:** D1-tabeller, batchingång med egen skrivbehörighet per källa, gemensam läsmodell, kort i
  appen, filter, räknare och Drift. `collector/store.js` ersätts då av D1.
- **PR 3:** körprocess per källa, extrasidor vid lucka, backoff, budget och riktig notiskö. Kräver
  medgiven åtkomst och ett separat beslut.
- Tolkarna är bara testade mot syntetiska sidor byggda efter arbetsorderns beskrivning. De måste
  prövas mot en tillåten verklig sida innan någon källa används skarpt.
