# Förslag: numrerade markeringar på bilderna

Nästa steg för Snabbvärdera. **Inte byggt.** Målet är att se vilka figurer systemet hittat, vad de räknats som och vad
det missat, och att kunna rätta direkt på bilden.

## Så ser det ut

- Varje hittad figur får en ram och ett nummer. Färg och bokstav visar kategorin (H häst, F föl, R ryttare, M människa,
  Ö övrigt), så att det går att läsa utan att skilja på färger. Osäkra får streckad ram.
- Bläddra mellan bilderna. Under bilden: "7 · Häst · osäker" och knapparna Häst, Föl, Ryttare, Människa, Övrigt, Fel.
- En missad figur läggs till med ett tryck på bilden.
- Med Samma parti är bilden som gäller märkt "Räknas". De andra visas som jämförelse och ändrar inte antalen.

## Data

Containern har redan ramarna i `analyse` (`worker-bild/container/vision.mjs`) men kastar dem. Den svarar i stället även med:

```json
{ "size": [1107, 827], "boxes": [{ "b": [0.12, 0.30, 0.21, 0.52], "g": "horse", "s": 0.81, "v": 0.93 }] }
```

- `b` är andelar av den skickade bilden, alltså den beskurna. Telefonen ritar på samma fil, så ingen omräkning behövs.
- `g` är kategorin som räknades, `s` detektorns säkerhet och `v` hur eniga referensbilderna är.
- `countImage` räknar i dag utan att spara vilken ram som blev vad. Den delas i `labelBoxes(boxes)` som sätter `g` och
  en summering. Ett test ska visa att antalen är desamma för samma ramar.
- Högst 40 ramar, cirka 60 byte styck: ungefär 2,5 kB per bild. `manual.js` och `quicklot.js` släpper igenom fältet.

## Lagring

- Osparat: ramarna ligger i bildtjänstens resultat, som raderas efter ett dygn. Bilden finns bara i telefonen.
- Sparat: `agent.per_image` får ramarna och `mine` rättelserna (`{ bild, ram, till }` och tillagda punkter). Ingen ny
  tabell och ingen extra rad. Utan sparade bilder visas bara listan, inte markeringarna.
- `agent` ändras aldrig. Rättelserna blir facit per figur, inte bara per parti.

## Räkningen

Antalen följer markeringarna på bilden som gäller. Ändrar du med plus och minus efteråt gäller dina antal, och raden
"3 fler än markerat" visas. Kalkylen är oförändrad. Sammanslagning mellan bilder ingår inte.

## Kostnad

Ramarna räknas redan ut, så ingen extra modell eller containertid. Ritningen görs i telefonen med HTML ovanpå bilden.
Bildtjänsten behöver driftsättas en gång. `VISION_VERSION` höjs inte: antalen är oförändrade och annonserna ska inte
läsas om. Äldre värderingar utan ramar visas som i dag.

## Ordning

1. `labelBoxes` med likhetstest, ramar i svaret och genom kön.
2. Visning med nummer och kategori, bara läsning.
3. Rättelse på bilden, sparad som facit.
4. Senare: samma vy för annonserna i granskningen, om du vill det. Kräver att bilden hämtas igen från källan.

## Klart när

- Antalen före och efter är identiska på regressionsbilderna.
- Ramarna sitter rätt för beskuren, återställd och justerad bild i 320, 390 och 430 punkters bredd.
- 40 ramar går att välja var för sig: vid överlapp väljs den minsta, och listan under bilden når alla.
