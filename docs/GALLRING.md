# Gallringen: Partier i Inköparen

Inköparen öppnas i vyn **Partier**. Där syns bara annonser som ser ut som större partier, i ordningen A, B och C, var och en
med skälet. Resten ligger under **Små och bortsorterade**. De äldre vyerna (Att granska, Märkta, Alla) är oförändrade.

Gallringen läser det som redan är insamlat när vyn öppnas. Den sparar inget, anropar ingen AI och påverkar varken
insamling, köer eller notiser. Reglerna finns i `lib/lotgate.js`, urvalet i `worker/src/lots.js`.

## Reglerna

Antalet tas från det säkraste som finns: dina antal, Gemini, annonstexten och sist den lokala bildanalysen.

| Prio | Känt antal, minst sex figurer | Okänt antal |
| --- | --- | --- |
| A | Vinst till Köp nu, eller ett bud under gränsen för ROI 50 % | aldrig |
| B | Budet är under noll-gränsen, priset saknas, eller antalet kommer bara från den lokala bildanalysen | Tydliga tecken på parti, och högst 20 hästar behövs för att gå plus |
| C | Går ihop bara om det finns ryttare med, eller sorten är okänd | Svagare tecken på parti |

Tecken på parti är hästar eller ryttare i plural, ord som paket och samling, flera modellnummer, stall och fordon, och ett pris
som är högt för en ensam figur. Bara ordet "hästar" ger C. Fyra eller fem figurer får C om de ger vinst till fast pris.
Nämns inte Schleich i rubriken blir det högst C, tills du eller Gemini har räknat.

Bortsorterat: färre figurer, inga tecken på parti, för dyrt även för 30 figurer, avslutat, märkt som irrelevant eller sålt,
och annonser på Vinted och Blocket som är äldre än 14 dagar.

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
