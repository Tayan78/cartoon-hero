# Blocket och Vinted till Inköparen

Inköparen kan läsa Vinteds och Blockets söksidor för Schleich och lägga fynden i samma kö som Tradera.
Källorna är avstängda tills du slår på dem under Drift. Traderas bevakning är helt skild från dem.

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

Bara den öppna söksidan läses, en sida per källa och tillfälle. Ingen inloggning, inga sessionskakor,
inget kringgående av spärrar och inga dolda API:er. Säger sajten nej stannar källan. Import och
manuella kort fungerar alltid.

## Slå på en källa

Drift → Inköparen · Vinted eller Blocket:

- **Prov:** läser och sparar. Fynden syns i Inköparen under "Äldre", inte i kön, och inget plingar.
- **Igång:** nya fynd hamnar i kön och räknas på Hem.
- **Notiser på:** nya, tydliga partier skickas även till Telegram. Kräver "Igång" och att `LOT_SCOUT` är på.
- **Av:** gäller direkt, även mitt i en läsning. Märkningar och annonser finns kvar.

Första läsningen är alltid tyst, och ett byte av läge skickar aldrig något i efterhand. Står det
"Stoppad" har sajten sagt nej; välj läge igen för att starta om.

## Drift

- Cloudflares minutschema startar `worker/src/external-run.js`. Vinted läses högst var sjätte
  minut (**240 sidor per dygn**) och Blocket högst var tredje (**480 sidor per dygn**).
- Turen tas med en enda skrivning i databasen, så två läsningar kan aldrig gå samtidigt.
- Vid fel ökar väntan till högst en timme. Vid 429 väntar den minst så länge sajten ber om.
- Processortid: tolkningen av Vinteds sida (3,8 MB, varav 80 % skript som tas bort först) tog
  0,1–0,3 s lokalt. 240 × 30 × 0,3 s = 2,2 miljoner ms per månad för Vinted. Cloudflares betalplan
  rymmer 30 miljoner. Kontrollera utfallet i Cloudflare efter första dygnet.
- Notiser sparas i samma transaktion som annonsen och skickas därefter. Pristak för Vinted:
  `SCOUT_MAX_SEK` (standard 500 kr). Blocket: 1 500 kr. Högst fem per timme och källa, giltiga i 15 minuter. `SCOUT_MAX_SEK=0` stänger av båda.
- Migration `0031_scout_sources.sql` lägger bara till tabeller.

## Blocket utan sortering

Blockets robots.txt tillåter inte adresser med `sort=`. Därför läses söksidan utan sorteringsval,
och Blocket väljer själv "Relevans". Det är samma sida och samma takt som förut.

- **Följden:** en ny annons kan hamna på sida två och då missas eller hittas senare. Äldre annonser som
  inte synts tidigare kan dyka upp som nya för oss.
- **Bytet** tar vid där den gamla sökningen slutade (`continues` i `lib/external/contract.js`). Inga
  annonser göms i en ny baslinje, och första läsningen ger inga notiser.
- **Åldern** på kortet ("7 tim", "19 dec") sparas när annonsen upptäcks (`seen_age_min`). En annons
  äldre än ett dygn ger aldrig notis.
- **Uppföljning i 14 dagar** visas i Drift: nya och relevanta annonser per dygn före och efter bytet,
  och tid från publicering till upptäckt. Relevant = märkt Räkna, eller sorterad som möjligt parti och
  inte märkt Ointressant. Siffrorna räknas ur sparade annonser och skriver ingenting.
- **Begränsningar:** åldern är avrundad av Blocket och räknas från senaste publiceringen, så en förnyad
  annons ser ny ut. Åldern saknas för tiden före bytet. Annonser som aldrig når första sidan syns inte i
  någon siffra; de märks bara som färre nya per dygn.
- **Tillbaka:** den gamla sökningens läge ligger kvar, så en återställd version fortsätter utan notiser i efterhand.

## I appen

- **Listan** blandar källorna i tidsordning. Filter: Alla källor, Tradera, Blocket, Vinted. Annonser som
  låg ute redan när en källa startade, eller kom i skuggläge, finns under "Äldre".
- **Lägg till annons** tar din länk, rubrik och pris. Det fungerar även när källorna är avstängda, och
  sidan besöks aldrig.
- **Räknaren på Hem** räknar exakt samma kort som "Att granska".
- **Drift** visar läge, senaste körning, fel, luckor och varför notiser uteblev, per källa.
- Appen frågar med `v: 2`. Äldre appar skickar inte `v` och får bara Tradera, som förut.

## Leverans till workern

`POST /external/<källa>` med huvudet `x-source-key`. Högst 150 kort och 256 KiB per del, högst fyra
delar per körning (`lib/external/batch.js`). Körningen räknas först när alla delar kommit.

Ingången behövs bara för en insamlare utanför Cloudflare och är stängd tills `SCOUT_BLOCKET_KEY` eller
`SCOUT_VINTED_KEY` (minst 24 slumpade tecken) läggs in. Schemat i workern använder samma kod direkt.

- Ändringar, händelser och läget sparas i en transaktion. Ett revisionsnummer hindrar att två samtidiga
  körningar skriver över varandra.
- En oförändrad sida skriver ingenting, utom ett livstecken var tionde minut.
- Skrivtak: 6 000 rader per dygn för båda källorna tillsammans, och aldrig över databasens tak. Når de taket syns det i Drift.
  Traderas skrivningar bromsas aldrig av de externa.
- Rubriker som inte ändrats på 90 dagar tas bort. Pris, märkning och id finns kvar.
- Migration `0030_scout_external.sql` lägger bara till tabeller. Stäng av i Drift; då behålls alla
  märkningar.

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
| `worker/src/external-run.js` | Schemat, läsningen från nätet och utskicken |
| `collector/` | HTML-tolkar, sidkontroll, lokal lagring med lås, körning och kommandon |

`lib/external/` saknar beroenden och körs även i workern. HTML-tolkarna i `collector/`
(med `parse5`) används av både workern och de lokala kommandona. `lib/lotscout.js` har fått en ny ingång,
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
- **Säljare:** Vinteds nummer på säljaren sparas som `seller_id`, aldrig namnet. Blockets söksida har inget nummer. Se [GALLRING.md](GALLRING.md).
- **Vinted och kursen:** prisändringar under 3 % räknas inte. Jämförelsen görs mot det sparade
  priset, så att många små steg ändå upptäcks. Det visade priset kan därför skilja upp till 3 %.
- **Uppsamlade annonser:** ingen notis om det gått över en timme sedan förra kompletta körningen,
  eller om inget ordinarie kort överlappar förra sidan (möjlig lucka).
- **Notis kräver** nivån "Granska först", en ålder på högst ett dygn (Blocket), känt varupris under taket (Vinted 500 kr, Blocket 1 500 kr), ingen oklar prisgrund,
  ingen betald placering och högst 5 per timme och källa. Alla skäl till utebliven notis räknas.
- **Leverans:** läget sparas före och efter varje utskick. Avbryts det däremellan blir statusen
  `osaker` och notisen skickas inte om. Exakt en leverans kan inte garanteras.
- **Bilder:** adressen till kortets egen bild sparas en gång per annons, bara från
  `images*.vinted.net` och `images.blocketcdn.se` (480 px bred). Inga bilder hämtas av servern eller lagras; webbläsaren laddar bilden från
  källan när kortet syns. Saknas bilden är kortet ändå giltigt. Adressen gallras med rubriken.
- **Svensk rubrik:** `lib/external/swedish.js` översätter finska, polska och danska ord med en egen
  ordlista, bara för visning och notistext. Originalet visas alltid. Okända ord lämnas som de är.
  Nya ord läggs till i listan; bedömningen i `assess.js` påverkas inte.

## Avvikelser mot prototyperna

- Python och hårdkodade reguljära uttryck är ersatta av Node och en HTML-tolk som följer webbläsarens
  regler. Klassificeraren är inte kopierad, utan den i repot används.
- Blocket: "Kan skickas" och "Betald placering" läses som egna etiketter. Prototypen letade i hela
  kortets text och kunde luras av rubriken. `50 kr/st` blir styckpris i stället för okänt pris.
- Blocket: priset lagras i öre. Prototypens rörliga gräns (30 kr per häst, 70 kr per
  ryttare) är inte med, eftersom arbetsordern vill jämföra med märkningarna först.
- Vinted: belopp med tusentalsavgränsare, flera hänvisningar i `aria-labelledby` och bild-alt som
  reserv stöds. Svenska och engelska etiketter stöds.
- Vinted: "paket" för högst 50 kr, oklart pris och svaga partisignaler hamnar i "Kolla bild".
- Säljarens numrering ("setti 2") räknas aldrig som antal.
- Fler händelser kan registreras samtidigt (till exempel nytt pris och ny rubrik).

## Verifierat och kvar

- **Vinted:** 22 december 2026 lästes den riktiga söksidan två gånger, en av dem genom hela kedjan i
  Cloudflares lokala körmiljö. Alla 96 annonser tolkades. Inte prövat från Cloudflares nät.
- **Blocket:** tolken är bara testad mot syntetiska sidor. Börja med "Prov".
- Extrasidor vid lucka är inte byggda. Med 96 annonser per sida behövs de bara efter långa avbrott, och
  luckan visas i Drift.
- Utvärdera efter en vecka, eller när minst 30 kort per källa är märkta.
