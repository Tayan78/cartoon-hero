# Köpnotiser i provläge, köpbedömning och uppföljning

Provläget skickar ingenting. De vanliga notiserna är oförändrade.

## Kortets status (`lib/cardstate.js`)

Servern avgör statusen. Exakt en gäller åt gången.

| Status | När |
|---|---|
| Väntar på bildanalys | Annonsen ligger i kön |
| Bildanalys pågår | Bilderna läses just nu |
| Dygnstak uppnått | Annonsen väntar och dagens tid är slut. Fortsätter efter midnatt UTC |
| Inga hästar eller ryttare identifierade | Bilden är läst, eller du har angett antalen, utan häst, föl eller ryttare |
| Otillräckligt underlag | Pris saknas, prisgrunden är oklar eller bilden saknas eller gick inte att läsa. Orsaken visas |
| Kräver manuell granskning | Kalkylen finns men antalet har låg säkerhet |
| Färdig värdering | Kalkylen finns med medel eller hög säkerhet, eller med dina antal |

Medan en omgång pågår är tid förbokad. Då visas väntande annonser som väntar, inte som dygnstak.

## Reglerna (`lib/notifyrules.js`)

En regel har lägsta vinst, lägsta ROI och lägsta säkerhet. Alla tre måste nås. En annons ger en träff när minst en
regel gäller. `mayNotify` prövas alltid först: låg säkerhet, bud och förlust kan inte släppas igenom av någon regel.
Startvärden: Bra vinst (100 kr, 50 %, medel) och Säker affär (50 kr, 30 %, hög). Du ändrar dem i
Inköparen → Köpnotiser (provläge). De sparas i `analysis_settings.rules`, skilt från schablonerna.

Listan räknas på den sparade ursprungsvärderingen (`analysis_forecasts`), alltså det systemet visste när notisen
hade gått. Nya gränser räknar om hela listan. Ett test kontrollerar att koden som skickar notiser inte använder reglerna.

## Köpbedömningen (`analysis_interest`)

"Köpintressant till dagens pris?" är en annan fråga än märkningen Relevant, som gäller till rätt pris. Svaret är ja,
kanske eller nej och sparas som en ny rad med systemets bedömning vid samma tillfälle. Den senaste raden per annons gäller.

- **Precision:** av annonserna systemet valde, andelen du ville köpa.
- **Recall:** av annonserna du ville köpa, andelen systemet valde.
- Båda räknas för reglerna i provläge och för enbart vinst över noll. Kanske räknas inte.
- Måtten gäller bara bedömda annonser. Bedöm även sådana som ser olönsamma ut, annars blir recall för hög.
- Du ser kalkylen när du svarar, så svaren kan påverkas av den.

## Verkligt utfall

Visas i en egen tabell och blandas aldrig med köpbedömningen. Bara köpta partier där alla registrerade föremål är
sålda räknas: försäljning minus inköpspris, före försäljningsavgifter.

## Före riktiga notiser

Minst 100 kontrollerade annonser, nästan rätt antal i minst 85 % och för hög vinst i högst 10 %. Beslutet är ditt.

## Återställning

`worker/rollback/0037_purchase_interest.down.sql`. Exportera `analysis_interest` först.
