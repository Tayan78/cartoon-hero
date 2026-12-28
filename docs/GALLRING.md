# Gallringen: Partier i Inköparen

Inköparen öppnas i vyn **Partier**, i ordningen A, B och C. A och B visas som kort med skälet. C är ett galleri med tre bilder
per rad: pris, plattform och en länk till annonsen. Tryck på bilden för hela kortet med skälet, märkningen och Räkna med Gemini.

**Mina relevanta** visar alla annonser du har märkt som relevanta, från alla källor, oavsett ålder och vad gallringen säger.
Resten av de prövade annonserna ligger under **Små och bortsorterade**. Att granska, Märkta och Alla är oförändrade.

Gallringen läser det som redan är insamlat när vyn öppnas. Den sparar inget, anropar ingen AI och påverkar varken
insamling, köer eller notiser. Reglerna finns i `lib/lotgate.js`, urvalet i `worker/src/lots.js`.

## Reglerna

Antalet tas från det säkraste som finns: dina antal, Gemini, annonstexten och sist den lokala bildanalysen.

| Prio | Känt antal, minst sex figurer | Okänt antal |
| --- | --- | --- |
| A | Vinst till Köp nu, eller ett bud under gränsen för ROI 50 % | aldrig |
| B | Budet är under noll-gränsen, priset saknas, eller antalet kommer bara från den lokala bildanalysen | Tydliga tecken på parti, och högst 20 hästar behövs för att gå plus |
| C | Går ihop bara om det finns ryttare med, eller sorten är okänd | Alla andra |

Tecken på parti är hästar eller ryttare i plural, ord som paket och samling, flera modellnummer, stall och fordon, och ett pris
som är högt för en ensam figur. Bara ordet "hästar" ger C. Nämns inte Schleich i rubriken blir det högst C, tills du eller Gemini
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

Lägg tillbaka den äldre koden och kör `worker/rollback/0040_partier_gemini.down.sql`.
