# Analyskön och kalkylen till Inköparen (fas 4, steg 1 och 2)

Räknar en försiktig vinst för varje relevant ny annons, helt skilt från bevakningen och notiserna.
Resultatet visas på korten i Inköparen (`docs/BILDANALYS.md`). Notiserna är oförändrade.

Kön läser antal och modellnummer ur **texten** och lämnar sedan bilderna till bildanalysen (`docs/BILDANALYS.md`).
Saknar både text och bild antal blir svaret `antal_saknas` i stället för en gissning. Ingen extern AI används.

## Flödet

1. Bevakningen (Tradera, Vinted, Blocket) skickar sina notiser och sparar annonserna precis som förut.
2. Sedan säger den till `Analyzer`, ett eget Durable Object, att titta efter nytt. Den väntar inte på svaret,
   och ett fel eller ett hängande anrop påverkar den inte. Schemat väcker dessutom kön varje minut som reserv.
3. `sweep` hittar relevanta annonser från de senaste 48 timmarna i `scout_hits` och `scout_external`
   (samma urval som granskningslistan) och lägger dem i `analysis_jobs`.
4. `runQueue` tar en annons i taget, nyast först, och sparar antal, modellnummer, frakt och antal bilder.

| Källa | Underlag |
|---|---|
| Tradera | ett anrop, `GET /v4/items/{id}`: rubrik, beskrivning, alla bildlänkar (högst 10) och frakt |
| Vinted, Blocket | rubriken och den enda bild som redan sparats. Annonssidan öppnas inte. |

Rubrik, beskrivning och säljare från Tradera sparas inte, bara siffrorna. Bildlänkarna ligger i bildkön tills
bilderna är lästa och töms sedan.

## Samma annons analyseras en gång

- Primärnyckeln är källa och annons-id. `input_key` består av analysversionen och innehållet.
- Nytt pris eller bud ger **ingen** ny analys: kalkylen räknas när den läses, med aktuellt pris.
- Ändrat innehåll ger en ny analys, högst fem gånger per annons.
- Turen tas i en enda skrivning med två minuters gräns. Ett avbrutet försök tas om. Efter fyra försök: `fel`.
- Väntan mellan försök är 1, 5 och 30 minuter. Vid 429 eller nyckelfel från Tradera avbryts omgången.

## Tak (`worker/src/limits.js`, räknas i databasen)

300 analyser och 5 000 skrivna rader per dygn (UTC), utöver databasens gemensamma dygnsbudget.
En tom kö skriver ingenting.

## Kalkylen (`lib/lotvalue.js`)

```
värde      = antal × schablon (eller modellpris)
vinst      = värde − försäljningsavgift − riskreserv − (pris + köparskydd + frakt)
ROI        = vinst / (pris + köparskydd + frakt)
```

| Schablon | Startvärde |
|---|---|
| Häst | 45 kr |
| Ryttare (bara säkra) | 75 kr |
| Övriga människor: bönder, skötare, stallpersonal, riddare | 0 kr |
| Föl | 25 kr |
| Okända figurer, andra djur, set och tillbehör | 0 kr |
| Okänd frakt | 99 kr |
| Försäljningsavgift när den verkliga saknas | 10 % |
| Riskreserv av försäljningsvärdet | 15 % |
| Köparskydd när källan inte anger det (Blocket) | 7 % |
| Minst antal sålda för ett modellpris | 3 |

Ändras i Drift → Inköparen · Analyskön → Schabloner. En ändring gäller direkt, utan ny analys.

- Tradera: köparskydd 2 kr + 5 %. Vinted: priset inklusive avgift från kortet.
- Rubriken går före beskrivningen. Fler modellnummer än antalet figurer: de billigaste räknas.
- Köp nu-priset används när det finns. Bud och utrop märks `preliminary`, eftersom slutpriset är okänt.
- Styckpris eller oklar prisgrund ger `prisgrund_oklar`, ingen vinst.

## Pristabellen (`model_prices`)

Räknas om en gång per dygn ur `listings`: sålda annonser med en enda figur och ett känt modellnummer,
senaste året, minst tre stycken. Lägre kvartilen används. Partier och andra märken räknas bort.
Gruppen (häst, föl, ryttare, övrig människa) kommer ur katalogen, som bara läses.
Katalogens `People` är alla människor. Bara figurer som heter ryttare (rider, jockey) räknas som ryttare.

## API

`/data/scout` med `op`: `analysis_status`, `analysis_list` (`limit`), `analysis_forecasts` (`limit`, `bought`),
`analysis_save` (`enabled`, `vision`, `values`), `analysis_correct` (`key`, `counts`) och `analysis_eval`.

## Stänga av och återställa

Drift → Analys av. Tabellerna tas bort med `worker/rollback/0033_lot_analysis.down.sql`. Då försvinner bara
kön, schablonerna och pristabellen.
Klassen `Analyzer` ligger kvar i Cloudflare tills en egen migrering tar bort den; utan kod som väcker den gör den inget.

## Rättat samtidigt: räknare som tappades

Cloudflare tömmer bevakningens minne mellan sökningarna. Därför skickades oförändrade annonser om och om igen,
taket på 5 000 rader nollades hela tiden och de flesta Tradera-sökningar räknades aldrig. Nu sparas läget
(`scout_state`) och räknarna (`usage`) i bevakningens egen lagring och skrivs till databasen var femte minut.
Anropen dras av först när databasen svarat.
