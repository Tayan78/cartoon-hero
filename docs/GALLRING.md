# Gallringen: Partier i Inköparen

Inköparen öppnas i vyn **Partier**, i ordningen A, B och C. A och B visas som kort med skälet. C är ett galleri med tre bilder
per rad: pris, plattform och en länk till annonsen. Tryck på bilden för hela kortet med skälet, märkningen och Räkna med Gemini.

**Mina relevanta** visar alla annonser du har märkt som relevanta, från alla källor, oavsett ålder och vad gallringen säger.
Resten av de prövade annonserna ligger under **Små och bortsorterade**. Märkta och Alla visar allt.

Gallringen läser det som redan är insamlat när vyn öppnas. Den sparar inget, anropar ingen AI och påverkar varken
insamling eller köer. Notiserna använder samma regler. Reglerna finns i `lib/lotgate.js`, urvalet i `worker/src/lots.js`.

## Reglerna

Antalet tas från det säkraste som finns: dina antal, Gemini, annonstexten och sist den lokala bildanalysen.

| Prio | Känt antal, minst sex figurer | Okänt antal |
| --- | --- | --- |
| A | Vinst till Köp nu, eller ett bud under gränsen för ROI 50 % | aldrig |
| B | Budet är under noll-gränsen, priset saknas, eller antalet kommer bara från den lokala bildanalysen | Tydliga tecken på parti, och högst 20 hästar behövs för att gå plus |
| C | Går ihop bara om det finns ryttare med, eller sorten är okänd | Alla andra |

Tecken på parti är hästar eller ryttare i plural, ord som paket och samling, flera modellnummer, stall och fordon, och ett pris
som är högt för en ensam figur. Bara ordet "hästar" ger C. Är rubriken på Tradera bara sökord, som "häst, djur, hästar, figur",
blir det högst C ([NOTISER.md](NOTISER.md)). Nämns inte Schleich i rubriken blir det högst C, tills du eller Gemini
har räknat.

**Okänt antal** räcker aldrig för att sortera bort en annons, inte heller tillsammans med ett högt pris. Hittar den lokala
bildanalysen inget är antalet okänt, inte noll.

**Färre än sex figurer** ger C om det är ryttare eller fjordingar, eller om fyra eller fem figurer ger vinst till fast pris.

Bortsorterat: för få figurer, för dyrt för ett känt antal, en enda figur eller ett enda modellnummer enligt rubriken, bara
tillbehör, ett enda annat djur, annan serie eller annat märke, avslutat, märkt som irrelevant eller sålt, och annonser på Vinted
och Blocket som är äldre än 14 dagar.

**Urvalet** (`selected`) är partier och oklara, plus de som insamlingen lade bland enstaka men som kan vara fler: rubriker med
"djur", "figurer" eller "gubbar", felstavade "Schleich", fjordingar, och hästar för minst 300 kr. Tradera-rubriker sparas inte, så
därifrån följer alla enstaka utan modellnummer med, och en fjording känns bara igen på Vinted och Blocket.

**Köp nu och auktion bedöms var för sig.** Köp nu är vad du betalar och ger vinst och ROI. Ett bud eller utrop är inte
slutpriset, så där visas i stället hur högt priset får gå för att gå plus och för ROI 50 %.

Schablonerna och kalkylen är desamma som i resten av appen (`public/lotcalc.js`).

## Granskad

Granskad betyder att du har sett annonsen. Det är skilt från Relevant och Irrelevant, som säger vad du tyckte: att märka en annons
granskar den inte, och tvärtom.

- **Markera som granskad** finns på varje kort, och **Markera alla visade annonser som granskade** under listan, med Ångra.
- Granskade döljs i Partier, Små och bortsorterade, Att granska och Äldre. **Visa granskade** tar fram dem.
  Mina relevanta, Märkta och Alla döljer aldrig något.
- Sänks priset visas annonsen igen med det gamla och det nya priset. Köp nu jämförs med Köp nu och bud med bud. På Vinted räknas
  ändringar från 3 %, som i insamlingen.

Priset vid granskningen sparas på raden (migration 0041). Regeln finns i `lib/review.js`, en gång i SQL och en gång i JS.
En sänkning syns bara om annonsen kommer med i en läsning igen. Vinted och Blocket läses bara på första sidan, nyast först.

## Säljare med flera annonser

Säljarens nummer följer med i Vinteds sida och i Traderas söksvar som redan hämtas, så det blir inga extra anrop. Bara numret
sparas, aldrig namnet. Det rensas tillsammans med rubriken efter 90 dagar. Blockets söksida har ingen säljare.

I C får en säljare med minst två aktiva annonser ett eget kort. Kortet har allt vi har sett från säljaren, även enstaka figurer.
Annonser i A och B har dessutom egna kort: de märks ut hos säljaren, räknas en gång där och granskas bara på sitt eget kort.

- **Aktiva** är på Tradera de som inte är avslutade, på Vinted de vi har sett de senaste 14 dagarna. En annons kan ha sålts sedan
  dess. Märk den som såld, så räknas den inte med.
- **Figurer** räknas för sig: kända antal, och i hur många annonser antalet är okänt.
- **Paketbud** räknas på de valda annonsernas pris vid 20, 30, 40 och 50 % rabatt och på ditt eget bud, före köparskydd och frakt
  (`public/bundle.js`). Auktioner är inte förvalda, eftersom budet inte är slutpriset. Appen kontaktar aldrig säljaren.
- En granskad säljare visas igen när en ny annons hittas eller ett pris sänks.

**Ordningen i C:** ryttare och fjordingar, säljare med flera annonser, övriga med nyast först, och sist de där märket är okänt.
Har en säljare en ryttare eller fjording i C ligger säljarens kort i den första delen.

## Räkna med Gemini

Knappen finns på varje annonskort och räknar en annons per tryck. Inget räknas automatiskt.

1. `lib/adgemini.js` frågar workern om annonsen redan har ett svar, om Gemini och marknadsplatsen är påslagna och om taket räcker.
   Säger workern nej hämtas inga bilder.
2. Bilderna hämtas till servern, rensas från EXIF och skickas i ett anrop. Från Tradera hämtas annonsens bilder, högst tio.
   Från Vinted och Blocket finns bara omslagsbilden, och Vinteds är liten (310 × 430). Saknas en bild skickas inget.
3. Reservation, anrop, kontroll och kostnad är samma kod som i [Snabbvärdera](SNABBVARDERA.md#gemini-experiment).

Svaret sparas i `quick_lots` med `ad_key`: antal, faktisk kostnad, modellversion och dina antal. `gemini_runs` har en rad per
anrop. Bilderna sparas aldrig.

**En gång per annons.** Ett klart eller pågående anrop för samma annons spärrar nästa i samma SQL-sats som reserverar
kostnaden. **Räkna igen** kräver en bekräftelse, och försvinner när du har kontrollerat antalen.

## I Drift

Under **Inköparen · Gemini**: huvudbrytaren, en brytare var för Tradera (av från början), Vinted och Blocket (på), och månadens
tak (50 kr från början). Den lokala bildanalysen har sin egen brytare och påverkas inte.

**Tradera.** API-villkoren tillåter att en annons ges till en modell för att besvara en fråga från dig, om varken appen eller
modellens leverantör använder den för att träna eller förbättra modeller. Därför: bara knappen, aldrig automatik, Google-projektet
ska ha aktiv fakturering, och Traderas annonser räknas inte i träffsäkerheten.

## Återställa

Lägg tillbaka den äldre koden och kör först `worker/rollback/0041_granskad_saljare.down.sql` och sedan
`worker/rollback/0040_partier_gemini.down.sql`. Med bara 0041 försvinner Granskad och säljarkorten.
