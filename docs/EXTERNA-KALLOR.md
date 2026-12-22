# Blocket och Vinted till Inköparen

Arbetsordern "koppla Blocket och Vinted till Inköparen" levereras i tre PR:er. PR 1 är den lokala
testkedjan, PR 2 kopplar in databasen och appen, PR 3 är driften per källa. **Fortfarande hämtas
ingenting från Blocket eller Vinted, och inga notiser skickas för dem.** Traderas bevakning är oförändrad.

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

Det finns ingen kod som läser från nätet än; den hör till PR 3. Det här gäller då: ingen inloggning,
inga sessionskakor, inget kringgående av spärrar och inga dolda API:er. Vid 403, inloggning eller
verifiering stoppas källan tills någon startar den. Import och manuella kort fungerar alltid.

## I appen (PR 2)

- **Listan** blandar källorna i tidsordning. Filter: Alla källor, Tradera, Blocket, Vinted. Annonser som
  låg ute redan när en källa startade, eller kom i skuggläge, finns under "Äldre".
- **Lägg till annons** tar din länk, rubrik och pris. Det fungerar även när källorna är avstängda, och
  sidan besöks aldrig.
- **Räknaren på Hem** räknar exakt samma kort som "Att granska".
- **Drift** visar läge, senaste körning, fel, luckor och varför notiser uteblev, per källa.
- Appen frågar med `v: 2`. Äldre appar skickar inte `v` och får bara Tradera, som förut.

## Leverans till workern (PR 2)

`POST /external/<källa>` med huvudet `x-source-key`. Högst 150 kort och 256 KiB per del, högst fyra
delar per körning (`lib/external/batch.js`). Körningen räknas först när alla delar kommit.

| Inställning i Cloudflare | Värde |
| --- | --- |
| `SCOUT_BLOCKET`, `SCOUT_VINTED` | `off` (standard), `import`, `shadow` eller `live` |
| `SCOUT_BLOCKET_KEY`, `SCOUT_VINTED_KEY` | Egen slumpad nyckel per källa, minst 24 tecken |

Utan läge eller nyckel avvisas allt. Nyckeln ger bara rätt att lämna kort för sin egen källa.

- Ändringar, händelser och läget sparas i en transaktion. Ett revisionsnummer hindrar att två samtidiga
  körningar skriver över varandra.
- En oförändrad sida skriver ingenting, utom ett livstecken var femte minut.
- Skrivtak: 2 000 rader per dygn för båda källorna, inom Inköparens gemensamma tak på 5 000.
  Traderas skrivningar bromsas aldrig av de externa.
- Rubriker som inte ändrats på 90 dagar tas bort. Pris, märkning och id finns kvar.
- Migration `0030_scout_external.sql` lägger bara till tabeller. Stäng av genom att sätta läget till
  `off`; då behålls alla märkningar.

## Delar

| Fil | Ansvar |
| --- | --- |
| `lib/external/contract.js` | Formatet: validering, nyckel (`vinted:123`), länk, belopp i öre |
| `lib/external/assess.js` | Innehåll och prisgrund. Använder textreglerna i `lib/lotscout.js` |
| `lib/external/compare.js` | Nytt sedan sist, händelser, kö, märkning, manuella kort |
| `lib/external/alert.js` | Notisbeslut med skäl, text och utskickskö |
| `lib/external/view.js` | Vad kortet visar. Bedömningen följer med först efter märkning |
| `lib/external/batch.js` | Delar upp och kontrollerar en leverans |
| `worker/src/external.js` | Tar emot, sparar och läser ut externa annonser |
| `collector/` | HTML-tolkar, sidkontroll, lokal lagring med lås, körning och kommandon |

`lib/external/` saknar beroenden och körs även i workern. HTML-tolkningen (`parse5`) hör till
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

- **PR 3:** nätläsning och körprocess per källa, extrasidor vid lucka, backoff och notiskö (tabellen
  för utskick kommer då). Startas i skuggläge, en källa i taget och Blocket först.
- Tolkarna är bara testade mot syntetiska sidor byggda efter arbetsorderns beskrivning. De måste
  prövas mot en tillåten verklig sida innan någon källa används skarpt.
