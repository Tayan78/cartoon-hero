# Partiförsöket – vilka Schleich-partier missar vi?

Arbetsorder 02. Ett avgränsat försök bakom en **avstängd** funktionsflagga. Bevakningens
urval, intervall, sett-markering och notiser är oförändrade. Försöket värderar inget och
skickar inga larm.

## 1. Flödet i dag (förutsättningar)

`worker/src/watcher.js` (Durable Object `Watcher`) → `worker/src/watch.js` → `lib/lots.js`

1. Var 30:e sekund: `POST /v4/search/advanced` med `categoryId 1000532`, `itemsPerPage 50`,
   `pageNumber 1`, `orderBy StartDateDescending`. Inga sökord, bara en sida.
2. `candidates()` (watch.js) för varje träff:
   1. redan sedd → hoppas över (sett-mängden i DO-lagringen, högst 5 000 id)
   2. `isLot` (lots.js): nischen matchar (`schleich`), nischens `exclude` slår inte till och
      rubriken har ett partiord (`LOT`: "st", "parti", "samling" …)
   3. `countFigures(title)` ger ett antal
   4. `toLot` → Köp nu eller auktion med Köp nu-pris
3. `evaluate` (watcher.js): styckpriser från appen krävs → `addShipping` (detaljanrop
   `items/{id}`) → `rankDeals` (lib/decision.js `mergeRules`/`maxBuy`) → minst 1,5× → notis.

`lib/decision.js` används också av `api/scan.js` (`decide`, `explainPrompt`).

**Annonser som aldrig når `rankDeals`**, med orsakskoden försöket sparar för urval A:

| Kod | Betyder |
| --- | --- |
| `ej_nisch` | rubriken nämner inte Schleich |
| `exkluderad` | nischens `exclude` slår till, t.ex. **sadel/sadlar, stall, tillbehör, transport, hage**. Ett parti med 6 hästar och sadlar sorteras alltså bort helt. |
| `ej_partiord` | inget partiord ("Mina Schleichhästar säljs tillsammans") |
| `inget_antal` | partiord men inget antal (eller bara räkneord som lots.js inte läser) |
| `ej_kop_nu` | ren auktion utan Köp nu |
| `kandidat` | går vidare till värderingen |

Efter kandidaturvalet faller annonser också bort utan styckpriser, utan frakt eller under 1,5×,
men det är värderingen, inte urvalet, och ingår inte i försöket.

**Begränsningar i insamlingen** (oförändrade, men mäts):
- 50 nya annonser per 30 s. Kommer fler mellan två sökningar missas resten, och de
  hittas inte heller vid nästa sökning. Försöket räknar `full_new_pages` (sidor där alla 50 var
  nya, alltså möjligt överflöde) och `max_new`.
- Bara kategori 1000532. Partier i andra kategorier syns inte.
- Bara rubriken (`shortDescription`). Beskrivning och bilder läses inte.
- Omstartade annonser får nytt id och räknas som nya (`items/{id}/restarts` används inte).
- Första körningen markerar allt som sett.

## 2. Två urval på samma söksvar

Med flaggan påslagen gör `scoutPoll` (worker/src/scout.js), efter den vanliga sökningen och på
**samma** svar, följande:

- **A** = `candidateReason` i watch.js. Det är samma funktion som `candidates()` nu anropar, så A
  är per definition dagens urval. Regressionstestet jämför dessutom med en kopia av den gamla
  koden över en korpus × alla annonsformer.
- **B** = `classify` i `lib/lotscout.js`, en ren textklassning i fem grupper:
  `parti` (möjligt häst-/ryttarparti), `oklart`, `enstaka`, `tillbehor`, `irrelevant`.
  - Hästar, ryttare och tillbehör räknas var för sig. Okänt antal är `null`. Modellnummer, årtal
    och priser räknas aldrig som antal (tal med enhet som kr/cm räknas inte heller).
  - Ingen global spärr på grimma/stall/sadel: "8 hästar med sadlar" är ett parti,
    "5 st grimmor" är bara tillbehör.
  - Andra märken (Breyer, Bullyland, Papo …) och "som Schleich"-jämförelser är `irrelevant`.
- **Annonsform** (`priceInfo`): `auktion`, `auktion_kop_nu`, `fast_pris`. Ett bud är alltid
  "ledande bud – inte slutpris", ett utropspris utan bud är "utropspris – inga bud än".
- **Orsakskoder** sparas för både A och B.
- Inga extra sökningar, inga detaljanrop och ingen AI. Fel fångas och har en tidsgräns
  (5 s) så att bevakningen aldrig störs.

## 3. Granskning i mobilen

**Analys → Fynd → Partiförsök** (eller `#scout`). Knappen syns bara när försöket är på eller
har data.

- Listan visar A:s urval, B:s urval (parti/oklart) och ett **slumpat kontrollurval på 5 %** av
  alla andra träffar (de som båda urvalen sorterade bort).
- Varje rad visar en direktlänk, annonsformen, vad priset betyder och pris/bud.
- Du märker **Värd att räkna på**, **Ointressant** eller **Oklar**. Först efter märkningen
  visas om A fångar den, B:s grupp och orsaker samt antalen. Ångrar du och märker om är
  märkningen inte längre blind (det står i vyn).
- En rad per annons. En ny sökning skriver bara när pris, bud eller klassning ändrats;
  första visningen och din märkning behålls.

## 4. Lagring, gallring och åtkomst

Tabellen `scout_hits` (migration 0029) innehåller annons-id, tider, annonsform, pris/bud,
A:s och B:s utfall med orsakskoder, antal, kontrollflagga och din märkning.
**Ingen rubrik, text, bild, säljare eller köpare.**

- Åtkomst: bara via appens token (`/api/marketdata` action `scout` → workern `/data/scout`).
- Gallring: raderna ligger kvar tills försöket avslutas. Då körs
  `worker/rollback/0029_lot_scout.down.sql` (`DROP TABLE IF EXISTS scout_hits`) i ett separat,
  beslutat steg. Ingen automatisk radering.
- Försöket läser eller skriver aldrig prisstatistiken (`sweep`, `lots`, marknadsanalysen).

## 5. Slå på och av

Flaggan är **av** som standard och finns inte i `wrangler.toml`.

- **På**: lägg till `LOT_SCOUT` = `1` som hemlighet på workern `loppis-bevakning`
  (Cloudflare → Workers → loppis-bevakning → Settings → Variables and Secrets → *Secret*,
  eller `npx wrangler secret put LOT_SCOUT` i `worker/`). En hemlighet ligger kvar vid nästa
  driftsättning; en vanlig variabel i panelen skrivs över av `wrangler deploy`.
- **Av**: ta bort hemligheten eller sätt den till `0`. Bevakningen fortsätter som vanligt och
  tabellen ligger kvar för granskning.
- Kontroll: `/status` på workern visar `scout` (pollningar, skrivna rader, fel, överflöde).

## 6. Kostnad

- Tradera: **0 extra anrop**. Försöket återanvänder söksvaret.
- AI: inga anrop.
- D1: en skrivning per **ny eller ändrad** annons (inte per pollning), plus två räknarrader i
  `usage` per pollning som skrev något. Det blir i storleksordningen några hundra till några
  tusen rader per dygn. Två spärrar gäller:
  - ett eget tak på `SCOUT_DAILY_MAX` = 5 000 rader per dygn
  - samma dygnsbudget som övriga stora skrivningar (`DAILY_WRITE_BUDGET` i data.js), som
    kontrolleras högst var 10:e minut med en läsning

  Når någon av dem pausar försöket till nästa dygn (UTC). Det syns som `scout.paused` i
  `/status`, och skrivningarna syns som `d1_rows_scout` i Drift. Läsningar i övrigt sker bara
  när du öppnar vyn.
- CPU: textklassning av 50 rubriker var 30:e sekund, försumbar.

## 7. Prisunderlaget (förslag, inte genomfört)

**Kartläggning:** statistik byggs i dag av avslutade sökträffar. Det sker i `lib/sweep.js` och
`lib/detail.js` (`findLots` med `itemStatus: "Ended"`), lagras i D1 och används av
marknadsanalysen (`worker/src/analytics.js`), modellkatalogen (`worker/src/model.js`), Fynds
styckpriser (`singles`) och därmed bevakningens värdering.

**Licensen** (https://api.tradera.com/licenses/api och `llms.txt`) tillåter inte att man bygger
prisstatistik av avslutade annonser eller kategoritotaler. De sanktionerade vägarna är
`pricing/sold-items` (högst cirka 4 månader bakåt, 1 000 anrop/dygn) och `pricing/suggestion`.

**Förslag i en separat arbetsorder:**
1. Pausa insamlingen av avslutade annonser (sweep/detail) bakom en flagga. Ingenting raderas.
2. Bygg styckpriser från `pricing/sold-items` i en ny tabell och jämför sida vid sida.
3. Byt källa för `singles` när jämförelsen är godkänd.
4. **Återställning**: slå på flaggan igen. Den gamla tabellen finns kvar orörd tills ett
   separat beslut tas om gallring.

Försöket i den här arbetsordern läser eller utökar inte den gamla statistiken.

## 8. Mätplan (efter separat beslut om aktivering, cirka 7 dygn)

Mätningen sker i produktion efter att flaggan slagits på. Den hålls helt åtskild från testerna
nedan, som bara använder påhittade annonser.

1. Slå på flaggan. Kontrollera `/status` → `scout.errors` = 0 efter en timme.
2. Märk dagligen i vyn (omärkta visas först).
3. Efter 7 dygn: `scout_report` (via appen eller `/data/scout`) ger:
   - överlapp per annonsform: båda / bara A / bara B / ingen, och hur många som saknar antal
   - orsakskoder för A och B
   - märkningar per urval och grupp
   - antal per dag och `full_new_pages`
4. Frågor att besvara: hur många "värd att räkna på" fanns bara i B? Hur många av A:s träffar
   var ointressanta? Hittar kontrollurvalet partier som båda missade? Hur ofta svämmar
   sidan över?
5. Rapporten stannar privat (inte i repot, inte i Actions-loggar).

## 9. Syntetiskt exempel, från sökträff till granskningsrad

Påhittad sökträff (samma form som `search/advanced`):

```json
{ "id": 900000001, "shortDescription": "Schleich 6 st hästar och 2 ryttare med sadlar",
  "itemType": "AuctionWithBuyItNow", "buyItNowPrice": 600, "nextBid": 160, "maxBid": 150,
  "bidCount": 3, "endDate": "2026-12-30T20:00:00+01:00" }
```

Raden i `scout_hits` (ingen rubrik sparas):

```json
{ "id": 900000001, "format": "auktion_kop_nu", "price_kind": "bud", "price": 150, "buy_now": 600,
  "bids": 3, "a_hit": 0, "a_reason": "exkluderad", "b_group": "parti",
  "b_reasons": "antal_hastar,antal_ryttare,hastar_plural,med_tillbehor",
  "horses": 6, "riders": 2, "ambiguous": 0, "control": 0, "version": 1 }
```

I granskningslistan, före märkning (blind):

```json
{ "id": 900000001, "url": "https://www.tradera.com/item/900000001", "format": "auktion_kop_nu",
  "price_kind": "bud", "price_meaning": "ledande bud – inte slutpris", "price": 150,
  "buy_now": 600, "bids": 3, "control": false, "label": null }
```

Efter märkningen "Värd att räkna på":

```json
{ "label": "rakna", "a_hit": false, "a_reason": "exkluderad", "b_group": "parti",
  "b_reasons": ["antal_hastar", "antal_ryttare", "hastar_plural", "med_tillbehor"],
  "counts": { "horses": 6, "riders": 2 }, "ambiguous": false }
```

Dagens urval missar annonsen eftersom "sadlar" står i nischens `exclude`. Försöket fångar den
som möjligt parti med 6 hästar och 2 ryttare.

## 10. Tester och kontroller

- `npm test`: bland annat `test/lotscout.test.js`, med arbetsorderns tabell, flaggan av,
  saknade fält, fel och tidsgräns i försöket, auktion med Köp nu och en hel `Watcher.poll`
  med låtsad Tradera och Telegram. Notiserna, sett-mängden och statistiken är identiska med
  flaggan av, med flaggan på och med en trasig databas.
- `node scripts/smoke.mjs`: granskningsvyn i 390 px, där bedömningen är dold före märkning
  och märkningen sparas.
- `scripts/tradera-schema-check.mjs`: läsande kontroll av REST v4 (search/advanced,
  items/{id}, pricing/sold-items). Kör **lokalt** med egna nycklar, aldrig i Actions:
  `TRADERA_APP_ID=… TRADERA_APP_KEY=… node scripts/tradera-schema-check.mjs`. Skriptet
  skriver bara fältnamn, typer, antal null och sammanräkningar, inga värden.
