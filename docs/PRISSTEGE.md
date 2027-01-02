# Prisstege och annonsbudget (Annonser → Kampanjer → Automatisering)

Automatiska prissänkningar för Köp nu-annonser på Tradera, byggda ovanpå kampanjverktyget. **Levereras i simuleringsläge och pausad.** Inga priser, annonser eller omstartsinställningar ändras förrän du själv slår på det.

Huvudregel: appen ändrar bara priset på den befintliga Köp nu-annonsen (`PUT /v4/listings/items/{id}/price`). Den avslutar, publicerar om eller startar aldrig om något. Allt som går fel registreras. (Att starta om utgångna annonser gör du själv under Lager, se `docs/LAGER.md`.)

## Vad som räknas

- **Med:** typ 3 (Köp nu) i grupperna standardhästar, föl och enkla djur. Exemplaret ska vara säkert kopplat till lagret, tillgängligt och ha fördelad slutlig kostnad.
- **Inte med:** auktioner, butik, paket, sålda, reserverade eller avslutade exemplar, okopplade annonser, och exemplar sålda på Vinted (kontrolleras mot `inv_orders` från andra kanaler före varje skrivning).
- **Steg per aktiv dag**, alltid räknat från det sparade startpriset: dag 1–14 0 %, 15–29 10 %, 30–44 20 %, 45–54 30 %, 55–60 40 %. Från dag 61 blir det ett beslut på Hem. Aktiva dagar är unionen av verifierade perioder, även över omstarter.
- **Flera steg passerade:** ett förslag till dagens nivå, som kräver godkännande (körs aldrig automatiskt).
- **Lämnas i fred:** manuell kampanj, pausat exemplar, eller ett livepris som avviker från det appen senast satte. Efter en manuell prisändring måste exemplaret återupptas aktivt.
- **Grupper:** standard (automatisk, av från början), tillbehör (av, max 40 %), ryttare och fjordingar (manuellt, prioriteras på Vinted), stall och fordon (manuellt, riktvärde dag 30, max 25 %), samlarobjekt (manuellt), reservdelar (paketbedömning), övrigt (manuellt).

## Golv och täckningsbidrag

Allt räknas i öre på servern (`lib/pricestep.js`).

- TB = pris − provision − kostnad − förpackning − nettofrakt − övrigt.
- Golvet är den lägsta hela krona som ger minst min-TB (15 kr) och klarar ett eventuellt manuellt golv. Ett pris under golvet höjs aldrig; förslaget blir bara "vid golv".
- Avrundning till 9 är avstängd från början.
- Kontrollfall: kostnad 25 kr, förpackning 2 kr, provision 10 %. 46 kr ger TB 14,40 kr och 47 kr ger 15,30 kr, så golvet blir 47 kr.

## Annonsbudget

- 500 starter per kalendermånad (Stockholmstid). Visar använt, planerat, disponibelt, senaste synk och om siffran är verifierad.
- Vid 400 varnar den, vid 450 spärras omstarter och vid 500 spärras allt. Reservationen är atomisk (`INSERT … SELECT … WHERE antal < tak`), så två samtidiga jobb kan inte gå över taket.
- Planeringsstöd: 300 nya, 100 omstarter, 50 paket och 50 i reserv.
- En prisändring skapar ingen ny period och räknas inte som en start i appen. Tradera har inte bekräftat det, se nedan.

## Lägen och körning

| Läge | Vad som händer |
|---|---|
| **Simulering** (standard) | Förslag och förklaringar sparas. Inga skrivningar; Godkänn är avstängt. |
| **Godkänn i grupp** | Du markerar rader och trycker Godkänn valda. Högst 25 åt gången. |
| **Automatiskt** | Nattkörningen skriver enkla ensteg. Hopp och beslut väntar ändå på dig. Kräver att "prisändring räknas inte mot 500" är verifierat. |

- **Global paus** och en brytare per regel. Pausen stoppar alla skrivningar oavsett läge.
- **Nattkörning:** körs i samband med Apps Scripts nattkörning (`/api/marketdata` → `nightly`). Tiden styrs av Apps Script, som inte har ändrats. Den kör aldrig skrivningar i simuleringsläget eller under paus.
- **Säkerhet per skrivning:** lås per exemplar och steg (`ps_locks`), så samma steg aldrig skrivs två gånger. Annonsen läses om direkt före skrivningen och allt räknas om; om något ändrats (pris, slut, försäljning, Vinted) avbryts skrivningen. Den markeras bekräftad först när Tradera svarat. Vid timeout eller 5xx blir den *osäker* och stäms av med **Stäm av osäkra** (läser livepriset).
- **Ångra** fungerar bara om livepriset fortfarande är det appen satte. Efter en ångring pausas exemplaret tills du återupptar det.

## Aktivera, pausa och återställa

**Aktivera (gör det själv när du är redo):**
1. Öppna Annonser → Kampanjer → Automatisering. Tryck **Simulera nu** och gå igenom förslagen och filtren (Prisgolv, Saknad kostnad, Baspris, Paus, Fel).
2. För äldre annonser utan säkert startpris: välj raderna och tryck **Godkänn aktuellt pris som baspris**.
3. Under Inställningar och verifiering väljer du läget **Godkänn i grupp**, tar bort bocken för **Global paus** och sparar. Slå på regeln *Standardhästar, föl och enklare djur*.
4. Markera några förslag och tryck **Godkänn valda**. Kontrollera priset på Tradera.
5. Välj **Automatiskt** först när Tradera har bekräftat att prisändringar inte räknas mot 500, och du har bockat i det under verifiering.

**Pausa:** bocka i **Global paus** och spara, eller stäng av regeln. Ett exemplar som ångrats eller fått ett manuellt pris står pausat tills du trycker **Återuppta** på raden.

**Återställa:**
- En sänkning: **Ångra** på raden. Det går bara om priset inte har ändrats efteråt.
- Helt av: välj **Simulering** och **Global paus**. Inga priser ändras då.
- Databasen: `worker/rollback/0027_price_steps.down.sql` tar bort tabellerna `ps_*`. Det påverkar inte annonser, lager eller kampanjer.

## Tradera: verifierat och saknat

Verifierat i Traderas hjälpcenter:
- Provision för privatpersoner: 10 % på sålda varor.
- Osåltavgift från annons 501 per kalendermånad, räknat på startdatum: 3–10 kr per osåld annons beroende på kategori.
- Omstarter och automatiska upprepningar räknas som nya perioder.
- Företag: 8 %, minst 2,40 kr och högst 160 kr. Gäller inte detta konto.

Saknas och spärrar därför Automatiskt:
- **Om en prisändring räknas mot 500.** Appen räknar den inte. Läget Automatiskt kräver att du bockar i att det är verifierat.
- **Externa starter:** osålda annonser som avslutats utan att appen sett dem syns inte. Budgeten är därför märkt *uppskattad* tills det är verifierat.
- Minsta avgift och tak för privatpersoner.
- Omstarter som Tradera gör automatiskt kan inte stoppas från appen; de räknas när appen ser dem.

## Provkörning med exempeldata

Röktestet (`scripts/smoke.mjs`) kör hela flödet mot testdata (annonser 8001–8006, inga riktiga annonser):

| Annons | Läge | Resultat |
|---|---|---|
| 8001 häst, start 79 kr, nu 71 kr, dag 30 | steg 20 % | förslag 71 → 63 kr, TB 29,70 kr |
| 8002 föl, start 69 kr, dag 56 över en omstart | steg 40 % | förslag 55 → 53 kr, begränsat av golvet |
| 8003 ko | kostnad saknas | ingen ändring |
| 8004 kalv | baspris saknas | ingen ändring, kräver baspris |
| 8005 sadel | tillbehör av | ingen ändring |
| 8006 auktion | ingår inte | ingen ändring |

I simuleringsläget görs noll skrivningar. Med 458 starter visar budgeten *Omstarter spärrade*, och Hem visar den som ett beslut. Med paus och regeln avstängd blir det 0 förslag med förklaring. I Godkänn i grupp ger en vald rad exakt en prisändring.

Automatiska tester: `test/pricestep.test.js` (beräkningar) och `test/pricestep-run.test.js` (skrivflöde mot falsk D1 och falskt Tradera: dubbla och parallella jobb, timeout och avstämning, Vinted-försäljning, manuell ändring, ångra, omstart, budget 499/500 och månadsgräns).

## Kända luckor

- Startpriset för äldre annonser kan inte läsas säkert från Tradera och måste godkännas som baspris.
- Analysen per steg bygger på bekräftade sänkningar och utgifter; TB är uppskattat. Osåltavgiftsrisken visas separat.
- Jämförelsegruppen (10 %) finns men är avstängd tills det finns tillräckligt med data.
- Windows-skrivbordet är emulerat som Chromium i 1280 bredd.
