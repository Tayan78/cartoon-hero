# Snabbvärdera: värdera ett parti från egna bilder

Inköparen → **Snabbvärdera**. Ta foto, välj eller klistra in upp till tio bilder av ett parti, till exempel från
Marketplace, en loppis eller en skärmdump. Svaret är antal, försäljningsvärde, vinst, ROI och högsta inköpspris vid
50, 100, 150 och 200 % ROI. Utan inköpspris visas värdet och maxbuden.

## Samma motor

- Bilderna läses av den befintliga bildtjänsten (`worker-bild/`, [BILDANALYS.md](BILDANALYS.md)). Ingen extern AI.
- Kalkylen är `valuate` i `public/lotcalc.js`, samma kod för annonserna, servern och telefonen. Därför räknas
  rättelser om direkt, även utan täckning. Schablonerna ändras i Drift och gäller båda.
- Maxbudet är det högsta pris i hela kronor som ger minst vald ROI, efter avgifter, riskreserv, frakt och köparskydd.
- Frakt: din uppgift, annars schablonen. Hämtning på plats ger 0 kr. Köparskydd räknas som för annonserna på Tradera,
  Vinted och Blocket och är 0 kr för Marketplace, loppis och privat säljare. Du kan skriva över båda.
- En annonslänk sparas som text. Appen hämtar aldrig sidan.

## Flera bilder

- **Samma parti från olika håll:** bilden med flest figurer gäller.
- **Olika grupper som ska summeras:** antalen läggs ihop, och den osäkraste bilden avgör säkerheten. En bild som inte
  gick att läsa ger låg säkerhet, eftersom en grupp då saknas.

## Skärmdumpar beskärs automatiskt

I en skärmdump upptar fotot ofta en tredjedel av bilden. Resten är marginaler, knappar och miniatyrer, som gör
figurerna mindre för detektorn och kan räknas som egna figurer. `public/shotcrop.js` hittar fotot i telefonen, innan
bilden skickas. Ingen modell, inget nätanrop, ingen ändring i bildtjänsten.

1. Bara bilder i telefonskärmens form (höjd minst 1,6 gånger bredden) prövas.
2. Gränssnittets bakgrund är de färger som fyller hela rader kant till kant, ljusa eller mörka. Saknas de är det ett foto.
3. Fyllda ytor med många nyanser är foton. Miniatyrer, knappar och text faller bort på storlek och nyanser.
4. Det största fotot föreslås om det är minst 15 % av skärmen och halva bredden, klart större än nästa och har tvära kanter.

| Svar | Bilden | Visas som |
|---|---|---|
| `skarmdump` | beskärs till fotot | Skärmdump, beskuren |
| `osaker` | hela originalet används | Kontrollera |
| `foto` | rörs inte | Beskär |

Tryck på bilden för att se förslaget på originalet, dra i hörnen, välja **Hela originalet** eller gå tillbaka till
**Förslaget**. Originalet ligger kvar i telefonen tills du börjar om, och varje beskärning görs från det. Sparar du
bilderna sparas det som lästes.

Mätt utanför repot på ritade skärmdumpar med känt läge (ljust, mörkt, helskärm, miniatyrer, foto under statusraden):
127 av 128 rätt, en behöll originalet, ingen fel. Sökresultat och chattar: 0 av 64 beskurna. Vanliga foton, även
klippta till telefonform: 0 beskurna av drygt 1 300 varianter. Beskärningen tar cirka 25 ms per bild i Chromium på en dator.
Den är inte tidsmätt på en telefon.

## Markeringar på bilden

Efter analysen visar varje bild sina figurer med ram, nummer, färg och bokstav (H häst, F föl, R ryttare, M människa,
Ö övrigt). Nummer 1 är den figur detektorn var säkrast på. **Streckad ram** är osäker: detektorns säkerhet är under
0,5, eller mindre än 60 % av referensbildernas röster ger gruppen. Nyp eller tryck + för att zooma.

Bilden kalkylen räknar på har grön kant och raden "Kalkylen räknar på den här bilden". Med Samma parti är det bilden
med flest figurer, som förut. De andra är jämförelse, och en rättelse där ändrar inte antalen om du inte väljer
**Räkna på den här**.

- Tryck på en figur för att byta grupp, bekräfta en osäker eller ta bort den.
- **Lägg till figur**: tryck på figuren eller dra en ram runt den.
- **Alla figurer på bilden är rätt nu**: bilden är genomgången. Gäller det alla bilder som räknas är antalen kontrollerade.

Kalkylen följer med direkt, i telefonen. Ändrar du sedan med plus och minus gäller dina antal, och skillnaden mot
markeringarna visas. **Återställ** tar bort alla rättelser.

Reglerna ligger i `public/marks.js` (samma fil på servern), vyn i `public/markview.js`. Bildtjänsten märker ramarna i
`labelBoxes` och räknar dem i `countImage`, så summan av ramarna är alltid antalen.

## Preliminärt svar

När första bilden är läst visas ett preliminärt resultat, märkt med hur många bilder som är lästa. Det går att rätta på
bilden direkt. Antalen med plus och minus, sparande och köp öppnas när alla bilder är lästa. Din första rättelse
eller genomgång låser bilden som räknas då. Visar en senare bild fler figurer får du veta det och kan byta själv. Är alla
bilder som räknas genomgångna när slutsvaret kommer är antalen kontrollerade. Det preliminära svaret sparas aldrig.

Uppmätt för fyra figurrika bilder med containerns storlek i drift: första svaret efter 33 s, alla efter 93 s. Ingen
extra analys görs. Lägg bilden som visar mest först, den läses först.

## Bilderna är privata

1. Telefonen skalar ner bilden till högst 1 600 punkter. Platsuppgifter och annan metadata följer inte med.
2. Bilden går till bildtjänstens egen lagring. Den har ingen länk och ligger aldrig i databasen eller i R2.
3. Den raderas så fort den är läst eller har misslyckats. Antalen och ramarnas lägen ligger kvar där i ett dygn. En kvarglömd bild raderas efter en timme.

Kryssar du i **Spara även bilderna** sparas nerskalade kopior i databasen (`quick_photos`). De försvinner med värderingen.
Utan sparade bilder ligger rättelserna kvar, men markeringarna går inte att visa.

## Förtur och tak

- Dina bilder går före annonserna, även mellan två bilder av en pågående annons. Bevakningen och notiserna använder
  inte bildtjänsten och påverkas inte.
- Containern startar när du väljer den första bilden och hålls varm i en minut.
- Dygnstaket är oförändrat, 2 000 sekunder. 500 av dem är reserverade för Snabbvärdera (`IMAGE_MANUAL_RESERVE`), så
  annonserna får högst 1 500. När tiden är slut, eller om tjänsten inte svarar, går det att fylla i antalen själv.

## Svarstid

Uppmätt med containerns storlek i drift (1/4 processor, 1 GiB), utan nätets tid:

| | Tid |
|---|---|
| Kallstart med referenser | cirka 9 s |
| Bild med 1 till 3 figurer | cirka 5 s |
| Bild med 8 figurer | cirka 10 s |
| Bild med 17 figurer | cirka 17 s |

Tiden följer antalet figurer. En beskuren skärmdump tar därför längre tid än förut när fler figurer hittas, ungefär
1 s per figur utöver 2 till 4 s för bilden. Telefonen ger upp först när ingen bild blivit läst på 150 s.

Målet på 15 sekunder nås alltså för vanliga bilder när containern hunnit starta, men inte för en bild med många
figurer. En större container skulle gå fortare men förbruka mer av det som ingår i planen.

## Troliga modeller

En modell nämns bara när likheten är minst 0,70 och nästa modell ligger minst 0,08 efter. Mätt på 2 976 referensbilder,
där den testade bilden togs bort: 34 % av figurerna får ett svar och 96 % av svaren är rätt. Saknas modellen bland
referenserna får 5 % ändå ett, felaktigt, svar. I röriga partibilder får få figurer något svar. Därför ändrar
modellerna aldrig priset.

## Det som sparas (migration 0036)

- `quick_lots.agent`: systemets bedömning med kalkyl, schabloner, version och antal per bild. Skrivs en gång.
  - `figures`: `{ id, i, b, g, s, v, m, ms }`. `id` är `bild.nummer` och byter aldrig figur. `i` är bilden, `b` ramen
    i andelar av den lästa bilden (`x0, y0, x1, y1`), `g` gruppen, `s` detektorns säkerhet, `v` röststödet, `m` och
    `ms` den mest lika modellen och likheten. Modellen är ett spår för senare och visas inte som ett svar.
  - `sizes`: bildernas storlek. `basis`: bilden som räknas, `null` när alla summeras.
- `quick_lots.mine`: dina antal, uppgifter och eget värde. Räknas med schablonerna från samma tillfälle.
  - `marks`: `{ basis, reviewed, edits }`. En rättelse är `{ id, g }`, där `g` är din grupp, `null` för en felaktig
    figur och samma som systemets för en bekräftad. Egna figurer har även `b`.
  - En rättelse får också ha `model`, `price_ore` och `ref` (referensbild). Servern sparar dem, men inget fyller i dem
    och kalkylen använder dem inte än.
- Sparar du inte raderas utkastet efter ett dygn.
- **Registrera köp** skapar inköpet och kopplar det till värderingen i ett steg (`purchase_id`). Ett dubbeltryck ger
  ett köp. Historiken visar vad som sålts. En värdering med köp går inte att ta bort.
- Under historiken räknas systemets träffsäkerhet på värderingar där du kontrollerat antalen, skilt från annonsernas.

### Som facit

`figures(agent, marks)` i `public/marks.js` ger varje figur med systemets grupp (`ai`), din (`g`) och om du bekräftat
den (`sure`). Använd bara bilder i `reviewed` för att mäta missade figurer: på andra bilder är en omarkerad figur
okänd, inte fel. Träning kräver också att bilderna sparades. `quick_photos.idx` är samma bild som `i`, och ramarna är
andelar, så de stämmer även i den nerskalade kopian.

Manuella värderingar ligger i egna tabeller, blir aldrig annonser i bevakningen och läses inte av notiserna.
`mayNotify` svarar dessutom alltid nej för dem.

## Bildformat

HEIC, JPEG, PNG och WebP. iPhone öppnar HEIC själv. Andra webbläsare laddar `public/vendor/libheif.mjs` (2 MB, LGPL-3.0),
bara när det behövs.

## Återställa

`worker/rollback/0036_quick_lots.down.sql` tar bort tabellerna. Exportera `quick_lots` först. Inköpen ligger kvar.
