# Affären – reselling av Schleich

Ett levande dokument om affären: läget, verktygen, besluten, lärdomarna och idéerna. Det är underlaget för affärsplanen och för samtal med Claude om affären. Appens tekniska delar står i [SYSTEM.md](SYSTEM.md), [README](../README.md) och [BACKLOG.md](BACKLOG.md).

**Senast uppdaterad:** 2026-12-16

> **Så uppdateras dokumentet:** när vi bestämmer eller lär oss något om affären i appens arbetstråd uppdateras filen via en PR. Ett Claude-projekt på claude.ai läser filen via GitHub-kopplingen (synka för att få senaste versionen). Siffror har alltid ett datum, eftersom de ändras.

---

## 1. Affären i korthet

- **Vad:** köper begagnade Schleich-figurer (främst hästar, ryttare, stall och tillbehör) billigt, bland annat på loppis och i partier, och säljer dem styckvis.
- **Var det säljs:** Tradera (huvudkanal), Vinted, och sajten Lelutalli.fi som visar Tradera-annonserna för köpare i Finland och Sverige.
- **Målgrupp:** i princip uteslutande kvinnor, både samlare och föräldrar. Allt utåt (sajt, bilder, texter) ska tilltala dem: ljust, pastell, mjukt och tryggt.
- **Säljs som:** privatperson, Köp nu-annonser i 30 dagar, begagnat i "lekt men bra skick enligt bild".

## 2. Läget i siffror

| Mått | Värde | Datum |
|---|---|---|
| Aktiva annonser på Tradera | 267 | 2026-12-16 |
| varav öppna för köpare i EU | 231 | 2026-12-16 |
| varav bara Sverige | 36 (29 figurer som slutar 23 dec, 7 reservdelar) | 2026-12-16 |
| Sålda på Tradera senaste 30 dagarna | 43 | början av dec 2026 |
| Tradera-omdömen senaste 12 månaderna | 97 positiva, 0 negativa (alias Joulupukkin) | dec 2026 |
| Vinted (tayan78) | betyg 5,0 av 573 omdömen, 1 238 sålda | 2026-12-13 |
| Lelutalli.fi | 231 produkter på finska, 361 på svenska, 582 sidor i sitemap | 2026-12-16 |

Typiska priser: små figurer runt 60–100 kr, ovanligare och utgångna modeller mer. Appen räknar Traderas avgift som 10 % (ändras under ⚙︎).

## 3. Verktygen

**Appen Loppisskannern** (privat PWA på iPhone):
- **Skanna:** fota ett föremål på loppis och få utpris, vinst, multipel och ett köpbeslut (grön, gul eller röd) enligt egna köpregler.
- **Fota annonser:** fota en figur i taget, AI:n (Google Lens och Gemini) tar fram modellnummer, ras, årtal, rubrik och text. Du granskar, godkänner och publicerar direkt på Tradera via API eller exporterar till ProLister.
- **Mina annonser och Analys:** sålt, till salu, priser per modell, sajtens besök och klick.
- **Bevakning:** en Cloudflare-worker bevakar Tradera efter fynd.
- **Katalogen** (repot schleich-databas): alla Schleich-modeller med nummer, ras, kön, år och finska namn.

**Sajten Lelutalli.fi:**
- Statisk sajt på Cloudflare Pages, byggs varje natt från annonserna. Domänen köptes hos Nordweb, DNS ligger hos Cloudflare.
- Finska och svenska, köpknappen går till Tradera. Ingen egen kassa.
- Byggd SEO-först: syftet är att synas i Finland, där utbudet av begagnat Schleich är litet.
- Statistik utan cookies: besök, klick på köpknappen, land, stad och enhet. Egna besök räknas inte (`?mina=1`).
- Förtroende: rutor med betyg från Tradera och Vinted, köparskydd via Tradera, FAQ.
- Search Console är kopplat och Google indexerar sajten.

## 4. Beslut och regler

- **Inga returer.** Köparskyddet går via Tradera och Vinted.
- **Frakt till EU:** EU-annonser publiceras med `acceptedBidderId 4` (bara EU) och Traderas egen frakt. Tradera räknar då frakten per land. Inga köpare utanför EU, eftersom frakten dit måste räknas för hand.
- **Vinted och Blocket** läses bara av Inköparen: den öppna söksidan, sällan och utan inloggning ([EXTERNA-KALLOR.md](EXTERNA-KALLOR.md)). Ingen skrapning av Facebook eller Tori.
- **Inga automatiska bud.**
- **Köparnas personuppgifter sparas aldrig.**
- **Cloudflare får aldrig kosta pengar för överförbrukning.** Allt ligger inom gratisnivåerna med egna tak (till exempel 7 GB annonsbilder).
- **Ahrefs:** kontot tillhör arbetsgivaren. Inget byggs automatiskt mot det.
- **Bilder på sajten:** bara egna foton.
- **Sajten:** inga tankestreck i texterna, vit bakgrund med pastellfärger.

## 5. Lärdomar

**Frakt** (Traderas egen frakt, ett paket, 2026-12-16):

| Köparens land | DHL | PostNord | DSV |
|---|---|---|---|
| Sverige | 49 kr | 59 kr | 49 kr |
| Danmark | 115 kr | 72 kr | 139 kr |
| Tyskland | 115 kr | 108 kr | 113 kr |
| Finland | 115 kr | 115 kr | 265 kr |
| Frankrike | 140 kr | 141 kr | 140 kr |
| Utanför EU | inget pris | inget pris | inget pris |

- En figur för 62 kr kostar alltså minst 177 kr för en finsk köpare, plus Traderas köparskyddsavgift. **Samfrakt är avgörande för Finland**, och den fungerar automatiskt i praktiken även på annonser via API och ProLister.
- Utanför EU räknar Tradera bara frakt med DHL Express, som inte finns på annonserna i dag.

**Finland:**
- Finska köpare söker på finska rasnamn och ord (hevonen, ori, tamma, varsa). Ordlistan finns i katalogen och på sajten.
- Tori.fi är Finlands motsvarighet till Blocket.
- Priset visas i euro (ungefärligt) med kronor inom parentes, eftersom Tradera tar betalt i SEK.

**SEO:**
- En kort, unik inledning på startsidan och på varje kategori- och rassida hjälper både Google och besökaren.
- Text som ändras dagligen är inget problem så länge den är sann och nyttig.
- Google ser sajten som en jämförelse- och katalogsajt som länkar till Tradera. Det är tillåtet, men egen text, egna bilder och tydlig avsändare väger tungt.
- Produktdatan har fraktpris till Finland och returvillkor. Säljaromdömen får inte användas som produktbetyg.
- Bot-klick fanns i början. Klick räknas nu bara från riktiga besök på sajten.

**Foto:**
- Godox-tält med inbyggt ljus. Bäst resultat: 2× på iPhone, låst exponering höjd med cirka +0,7, stativ med Bluetooth-knapp, ljus snett uppifrån och framifrån.
- Snabbast med bäst kvalitet: fota en omgång i iPhones kameraapp och välj bilderna med 🖼 i appen.
- Appen sparar annonsbilder upp till 2 400 pixlar (sedan 2026-12-16).
- Ny telefon ger liten skillnad i tältet. Makro kan vara värt det för närbilder på skick.

## 6. Idéer och nästa steg

| Idé | Läge |
|---|---|
| **Inköpsprogram:** alla annonser från alla plattformar på ett ställe | Plan finns: Traderas API, mejlbevakningar från Blocket och Tori till en egen adress, "Dela till appen", aviseringar. Väntar på val av plattformar, produkttyper och länder. |
| Öppna de 36 annonserna för EU | Görs i Traderas säljarinställningar. Sajten tar med dem automatiskt. |
| Nyhetsbrev och önskelista | Pausat. Kräver integritetspolicy (GDPR). |
| Egen e-handel på Lelutalli.fi | På sikt. Domänen valdes för att inte låsa sig till figurer. |
| Kategoribilder och rasbeskrivningar på finska | Föreslaget. Kräver egna foton. |
| Sidor per hästmodell (katalogsidor) | Föreslaget, för fler sökord. |
| Search Console-data i appen | Föreslaget. |
| Ljus framifrån i fototältet | Testa att flytta lampan till taket framme, sedan eventuellt en LED-stav (dagsljus, CRI 95+). |
| Sälja på Tori | Utrett, ej beslutat. |

## 7. Öppna frågor för affärsplanen

- Vad är målet: extra inkomst, heltid eller en egen e-handel? På vilken tidshorisont?
- Vad tjänar affären per figur i dag, efter inköp, avgifter, frakt och tid?
- Var är flaskhalsen: inköp, fotografering, annonsering eller efterfrågan?
- Hur stor är efterfrågan i Finland, och vad krävs för att den ska bli försäljning?
- Ska utbudet breddas: fler märken (Papo, Collecta, Bullyland), fler leksaker eller nytt?
- Vilka mått ska följas varje månad (sålt antal, snittpris, marginal, tid per annons, besök och klick från Finland)?
- Vilka steg testas först, med vilken kostnad och vilket mål innan nästa steg?
