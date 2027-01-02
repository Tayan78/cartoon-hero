# Hem

Hem visar hur försäljningen ligger till mot målet, vad som brådskar och var du kan fortsätta.
Allt annat som tidigare låg på startsidan har flyttats (se nedan).

## Ordning

1. **Sidhuvud:** hälsning efter tid på dygnet (förnamn från Inställningar om det är ifyllt), datum och ett kugghjul till Inställningar. Under Inställningar finns Drift och försäljningsmålen.
2. **Nästa uppgift:** den viktigaste uppgiften får ett eget kort med sidans enda stora knapp, till exempel Packa.
3. **Sedan:** högst tre rader till, med "Visa alla" om det finns fler. Rader med noll visas inte, och varje rad öppnar sin kö.
4. **Fortsätt där du slutade:** den senaste giltiga aktiviteten (fotopass i en låda, mottagning eller annonsutkast). Kortet döljs när ingen finns.
5. **Försäljning:** månadens försäljning med mål, procent och avvikelse mot dagens plan, en mätare och årets resultat mot årsmålet. Raden under visar bruttovinst (när kostnaden är känd), sålda och ordrar. Ett tryck öppnar Verksamheten.
   Därefter **Senaste försäljningar:** de tre senaste. Ett tryck öppnar ordern om den är kopplad till lagret, annars Verksamheten.
6. **Meny:** Hem, Lager, Skapa, Annonser och Analys. Skapa öppnar ett ark ovanpå vyn, så att fliken och scrollläget ligger kvar.

## Siffror (samma definitioner som Verksamheten)

- **Källa:** books `home` i `worker/src/books.js`, som återanvänder `salesList` (Tradera `own_sales` + `sales`) och `itemCosts`.
- **Intäkt:** varupris. Kundbetald frakt, utbetalningar och marknadsdata räknas inte, och privata försäljningar räknas inte heller.
- **Sålda** räknar varor (`item_count`). **Ordrar** räknar unika ordrar: Tradera per order-id, övriga per rad.
- **Bruttovinst** är intäkt minus fördelad kostnad för sålda varor. Om någon kostnad är okänd visas den inte. En verklig nolla visas som 0 kr.
- Tiden räknas i Europe/Stockholm.
- **Plan:** månadens plan är månadsmålet × dag / dagar i månaden. Årets plan är tidigare månaders mål plus månadens plan. Stapeln klipps vid 100 %, men procenten visas som den är. Saknas målet, eller är det noll, döljs jämförelsen.
- **Mål** sparas i tabellen `sales_goals` (migration 0026) och följer med mellan enheter. För 2027 visas startförslaget (100 000 kr, fördelat 6 000–16 000 per månad) tills du sparar egna mål. Förslaget skrivs aldrig automatiskt, och sparade mål skrivs aldrig över. Månaderna måste summera till årsmålet.
- **Kontrollfall 18 januari 2027:** 4 850 kr ger 81 %, 4,85 % av året och 1 366 kr före plan. Med en kostnad på 1 455 kr blir bruttovinsten 3 395 kr. Fallet testas i `test/home.test.js` och i smoke-testet.

## Att göra – prioritet

| Ordning | Rad | Källa | Öppnar |
|---|---|---|---|
| 1 | Synkfel: Tradera-kontot utloggat | `tradera_status` | Drift |
| 1 | Kunde inte hämta lagret eller annonserna | misslyckat anrop | kön |
| 1 | Ordrarna kan vara inaktuella (senaste lyckade hämtning) | `tradera_status` → `sync.synced_at` äldre än 36 h | Drift |
| 2 | Ta bort sålda annonser, risk för dubbelförsäljning | lager `dashboard.risk` | Lager → Reda ut |
| 3 | Packa ordrar | `dashboard.to_pack`. Ordrar som är markerade som skickade på Tradera stängs av sig själva (`closeShipped`) | Lager → Order |
| 4 | Koppla Tradera-försäljningar till lagret | `dashboard.unmatched` (öppna utredningsuppgifter för Tradera-order) | Lager → Reda ut |
| 5 | Fotografera lådor | lager `photo_boxes` | Lager → Fota figurer |
| 6 | Lägg ut utgångna annonser igen | `dashboard.expired` | Lager, filtret Utgångna på Tradera |
| 7 | Granska annonser | `/api/home` listings.ready | Annonser → Granska |
| 8 | Exportera godkända annonser (Tradera-export) | listings.approved | Annonser → Klara |
| 9 | Skicka annonser till AI | telefonens bildgrupper utan "skicka" | Annonser → Skicka |

Det som inte brådskar visas inte på Hem: Vinted-paket att reda ut ligger i Lager → Reda ut, stall och fordon i Lager → Lådor → Stall och fordon.

Samma arbete räknas bara en gång. Lådan i Fortsätt räknas inte i fotokön, och utkastet i Fortsätt räknas inte i Skicka.

"Du är ikapp!" visas bara när alla källor har svarat utan fel och det varken finns uppgifter eller pågående arbete. Finns bara pågående arbete döljs Att göra-kortet.

Hem hämtar bara lätta svar: lagrets `dashboard` med `brief: true` och `tradera_status`. Den tunga driftöversikten (`dashboard` i `api/marketdata.js`) hämtas bara i Drift.

Väntar ordrar på att packas frågar Hem Tradera i bakgrunden, högst var 10:e minut (`tradera_sync`). Samma kontroll görs varje natt. En order stängs bara när alla dess annonser är skickade på Tradera.

## Fortsätt (utan extra registrering)

`public/resume.js` sparar den senaste aktiviteten i telefonen (`home_resume`) med stabila id:n:

- **Foto:** sparas när en låda öppnas. På Hem hämtas lådan på nytt (`box_photo` och telefonens väntande bildgrupper, `queueOf`). Ett tryck öppnar kameran direkt för första exemplaret som är kvar, med samma lager-ID, så inget nytt lagerexemplar skapas. Kortet försvinner när lådan är klar.
- **Mottagning:** sparas när du räknar. På Hem hämtas `receive_context` (serverns utkast) och telefonens utkast. Kortet försvinner när mottagningen bekräftas eller utkastet saknas.
- **Annonsutkast:** sparas när en bildgrupp sparas utan att skickas. Kortet försvinner när utkastet skickas eller tas bort.

## Flyttat från Hem

| Funktion | Ny plats |
|---|---|
| Marknadens vecka/månad, andel, topplista | Analys → Schleich på Tradera (överst) |
| Inköp och break-even | Analys → Inköp och break-even (och Lager → Partier) |
| Saknar plats, saknas, inventering, opublicerat | Lager → Lådor → Alla figurer (filter) |
| Resultat och verksamheten | Analys → Ekonomi → Verksamheten |
| Inköparen (tidigare Fynd) | Analys → Inköparen |
| Kanalstatus, körningar och loggar | Inställningar (kugghjulet) → Drift |
| Exporthistorik | Annonser → Utlagda |

## Skapa

Fotografera från lager, Fota ny produkt, Registrera inköp, Ta emot parti (Lager → Partier), Registrera försäljning (Verksamheten), Registrera kostnad (Inköp → Kostnader) och Skanna på loppis.

## Länkar och bakåt

Varje vy får en adress (`#lager`, `#books`, `#lots` …). Webbläsarens bakåtknapp och direktlänkar fungerar. Bakåtpilen i appen ersätter historikposten.

## Kända luckor

- **Prototypfilen Hem-prototyp.html fanns inte bland bilagorna.** Hem är byggt efter den skrivna arbetsordern.
- **"Leverans bekräftad" finns inte som status på inköp.** Därför skapas ingen mottagningsuppgift automatiskt. Mottagning startas från Skapa → Ta emot parti. Ett inköp på väg ger aldrig en falsk mottagning eller förlust.
- **Vinted-utkast som kräver manuell publicering** kan inte skiljas ut i data. Raden "Publicera på Vinted" finns därför inte än. Tradera-exporten finns kvar.
- **Annullering och retur** hanteras inte i Verksamheten. Hem följer samma definition.
- **Fotopassets läge per låda** ligger i telefonen. Siffrorna (klara/kvar) kommer från servern och syns på alla enheter, men kortet Fortsätt visas bara på enheten där du fotade. Mottagningsutkast finns även på servern.
- **Direktlänkar till en lagerflik** (till exempel Order) öppnar Lager på senaste fliken. Adressen anger bara vyn.
