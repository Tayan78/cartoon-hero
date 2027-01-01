# Produktregistret

Ett gemensamt register över Schleichmodeller för Inköparen, lagret och annonserna. Modellen är alltid
`item` i databasen `schleich`. Butikernas poster, priser, namn och bilder ligger i egna tabeller bredvid.

**I appen:** Analys → Produktregister. Knappar finns också i lagrets exemplar, i Vinted-utkastet
("Titel ur produktregistret"), i Modeller och som en rad på korten i Inköparen.

## Regler

- Butikernas pris är ett **utropspris**. Det blir aldrig ett slutpris, inte heller när varan är slutsåld.
- Ett nummer kopplas bara när det är **exakt lika** med `item.item_number` och finns en gång. Flera träffar,
  ledtrådar och saknade nummer granskas för hand och påverkar inga priser.
- Nya varor, paket, delar ur set och osäkra träffar visas var för sig, utanför prisintervallet.
- Ingen valuta räknas om. Belopp sparas i minsta valutaenhet.
- Egna försäljningar: bara slutförda styckförsäljningar ger median, och först från tre. Köparens land
  registreras under Verksamheten → Försäljning (bara landskoden, tomt = okänt). Okänt land redovisas för sig.
- Butikernas bilder är referens. De läggs aldrig i en annons.
- Importen skapar aldrig modeller och ändrar aldrig `item`, lager, annonser eller `figure_refs`.

## Delar

| Del | Fil |
|---|---|
| Tabeller | `worker/migrations-catalog/0001_market.sql` |
| Mottagning av import | `worker/src/market-import.js` (`/catalog-import`, egen nyckel) |
| Import från datorn | `scripts/catalog-import.mjs`, `scripts/catalog/` |
| Uppslag och granskning | `worker/src/market.js` (via `/data/catalog`) |
| Regler för matchning, språk, skick | `lib/catalog/` |
| Appen | `public/produkt.js`, `api/catalog.js` |

Bindningar: `CATALOG` (D1 `schleich`), `DB` (D1 `loppis`) och `REFS` (R2 `schleich-referens`, **privat**).
Databaserna läses var för sig; inga frågor går över båda.

Köparens land ligger i `sales.buyer_country` och `own_sales.buyer_country` (migrering `0032_buyer_country.sql`). Vinted-köp
i katalogen paras ihop med appens försäljning på mejlets id. Hittas inget exakt id är landet okänt.

## Införande

1. Skapa den privata R2-ytan `schleich-referens`. Utan den stoppar driftsättningen.
2. Merga. Flödet kör `npm test`, migreringarna för `loppis`, migreringarna för `schleich` och lägger ut workern.
   Innan importen är gjord svarar registret "inte importerat än" och resten av appen fungerar som vanligt.
3. Appen → Produktregister → Import → **Skapa importnyckel**. Gäller sju dagar och ger bara rätt att importera.
4. Kör importen med nyckeln i `CATALOG_IMPORT_KEY`:

```
node scripts/catalog-import.mjs dry-run  --env prod --data <startpaketet>
node scripts/catalog-import.mjs metadata --env prod --data <startpaketet>
node scripts/catalog-import.mjs activate --env prod
node scripts/catalog-import.mjs images   --env prod --data <startpaketet> --archives <mapp med zip-filerna>
node scripts/catalog-import.mjs status   --env prod
```

Prova först lokalt med `--env local --db <fil.sqlite>`: samma kod mot en egen fil och en mapp i stället för R2.

- `metadata` laddar en ny version vid sidan av. `activate` byter först när alla antal stämmer.
- Avbryts något: kör samma kommando igen. Färdiga rader och bilder hoppas över. Samma dataset ger aldrig en ny version.
- En bild blir `redo` först när storlek, SHA-256 och filtyp stämmer och filen har lästs tillbaka. Fel loggas
  med arkiv och filnamn (`status`) och kommandot slutar med felkod 1.
- Dina bekräftade och avvisade kopplingar och egna titlar skrivs aldrig över.
- Bilder som använts för olika modeller spärras som referens men finns kvar i granskningen.

## Återställning

- Stäng av i appen: `PRODUCT_REGISTER = "0"` i `worker/wrangler.toml`. Inget raderas.
- Förra versionen: `node scripts/catalog-import.mjs rollback --env prod`. Finns ingen tidigare blir registret tomt i appen.
- Ta bort tabellerna: `worker/rollback/catalog-0001_market.down.sql`. Granskningar och egna titlar försvinner då.
- D1 Time Travel kan återställa hela databasen 30 dagar bakåt.

## API

`POST /api/catalog` med appens lösenord och `{ action: "registry", op, … }`:

| Arbetsordern | `op` | Fält |
|---|---|---|
| Sök | `search` | `q`, `lang`, `store`, `country`, `in_stock`, `link_status`, `kind`, `limit` (högst 50), `offset` |
| Produkt | `item` | `item_id`, `lang` |
| Priser | `prices` | `item_id` |
| Titel | `title`, `title_save` | `item_id`, `lang`, `text` |
| Uppslag i omgång | `resolve` | `numbers` (högst 200), `lang` |
| Referensbilder | `reference_images` | `item_id` |
| Granskning | `review`, `review_save` | `status`, `pid`, `decision` (`verify`, `reject`, `reset`), `item_id`, `revision` |

Bilder: `GET /api/catalog?image=<sha256>`, samma lösenord. Bara färdiga bilder ur registret, aldrig en fri sökväg.

`resolve` svarar i samma ordning som frågan med `found`, `ambiguous`, `unknown` eller `invalid`, och ställer lika många
databasfrågor för 1 som för 200 nummer. Inköparen gör uppslaget efter att listan har ritats och väntar högst fyra
sekunder. Notiserna använder inte registret.

## Index

- `item` slås upp med `ix_item_number`, prishistoriken med `ix_mp_history` och bilderna med primärnyckeln.
- Sök i butiksposter läser alla poster i den aktiva versionen (`ix_ml_model`), eftersom ord får stå mitt i ett annat ord
  ("hevonen" i "Vuonohevonen"). Med några tusen poster behövs inget sökindex.
- Modellerna söks i workerns minne (läses om varje minut), eftersom SQLite inte jämför å, ä och ö utan accenter.

## Kostnadstak

Referensbilderna får ta högst 2,6 GB (`MAX_TOTAL_BYTES`) och annonsbilderna 7 GB (`R2_MAX_BYTES`), av 10 GB som ingår.

## Bildlikhet och modellförslag (fas 3)

Poster utan säker modell får förslag genom bildlikhet, rubrik, kön, årtal och nummerledtrådar. **Ett förslag är aldrig
en koppling.** Det påverkar varken priser, uppslag eller Inköparen förrän du har godkänt det.

| Del | Fil |
|---|---|
| Tabeller | `worker/migrations-catalog/0002_image_match.sql` |
| Vektorer ur bildarkiven | `scripts/catalog/vectors.mjs` |
| Regler och beräkning | `lib/catalog/suggest.js`, vikter i `suggest-weights.js` |
| Mätning och inlärning | `scripts/catalog/suggest-eval.mjs` |
| Lämna in till registret | `scripts/catalog/suggest.mjs`, `worker/src/image-match.js` |
| Granskning i appen | `public/forslag.js` |

**Vektorerna** görs med samma modellfil, beskärning och kodning som `figure_refs` (DINOv2-small, int8, ONNX, 768 tal som
float16 i base64). De ligger i `image_vectors` i databasen `schleich`. `figure_refs` läses men ändras aldrig, och appens
bildsökning använder fortfarande bara den. Vyn `image_references` håller isär säkerheten:

- `verifierad`: du har godkänt posten.
- `kandidat`: butikens nummer i rubriken stämmer med katalogen.
- `okand`: ingen modell än, eller en del ur ett set. Bilden är sökbar men bevisar ingen modell.

**Nivåer:** säkert från 90 %, troligt från 60 %, annars osäkert. "Säkert" kräver dessutom en bildlikhet på minst 0,8, och
djur blir högst "troligt", eftersom de inte nådde 90 % rätt i mätningen. Sannolikheten är inlärd på poster med känt nummer: numret
döljs, bilder och rubriker från samma butik räknas inte, och en tredjedel av posterna får sin rätta modell borttagen.

Så här kör du, när migreringen är ute och importnyckeln gäller. Inget räknas ut i molnet och ingen bild lämnar datorn:

```
npm install --no-save sharp
node scripts/catalog/vectors.mjs --data <startpaketet> --archives <mapp> --out v0.jsonl --shard 0/4   (även 1/4, 2/4, 3/4)
node scripts/catalog/suggest.mjs vectors --env prod --vectors v0.jsonl,v1.jsonl,v2.jsonl,v3.jsonl
node scripts/catalog/suggest.mjs run     --env prod --data <startpaketet> --vectors … [--dry]
node scripts/catalog/suggest.mjs status  --env prod
```

En ny körning gäller först när alla rader är inne. Kör `run` igen när du har granskat en omgång: det du godkänt blir
referens och det du avvisat föreslås inte igen. `state` sparar underlaget för mätningen, som inte får läggas i Git.

| `op` | Fält |
|---|---|
| `suggestions` | `group` (`hastar`, `ryttare`, `djur`, `tillbehor`), `level`, `limit`, `offset` |
| `suggestion_reject` | `pid`, `item_number`, `undo` |
| `review_save` med `decision: "number"` | `item_number` för en modell som saknas i katalogen |

**Återställning:** `worker/rollback/catalog-0002_image_match.down.sql` tar bort vektorer och förslag. Dina godkända
kopplingar ligger kvar i `market_item_links`.

## Ryttare och människor

Ett eget register för figurer som har smeknamn men ofta saknar artikelnummer (Produktregister →
**Ryttare och människor**). Ridlärare och hästskötare är övriga människor; en voltigör är ryttare.

- Varje modell har ett permanent ID (`R0001` …) som aldrig återanvänds. Smeknamnet är ett sökord.
  Flera modeller får heta samma sak om fältet *Utseende* skiljer dem åt.
- Alias, finskt och svenskt namn, artikelnummer och flera originalset är frivilliga. Lägger du till
  ett namn, alias eller nummer som redan finns visas den modellen först.
- 25 namn finns från början som **förslag**. Setnumren bland dem kommer ur butiksrubriker och är
  obekräftade tills du sparar modellen.
- **Koppla butikernas bilder** visar en butikspost i taget med förslag: namnet i rubriken först, sedan
  likhet mot redan kopplade bilder (färdiga vektorer, inga AI-anrop). Inget kopplas av sig självt. Fel
  bild kan avvisas, och ett beslut kan ångras.
- Butikernas bilder är bara referens och används aldrig i en annons. Egna bilder går före.
- Lagret (`loppis`) bär modell-ID och namn. Inga nycklar eller frågor går mellan databaserna.

| `op` | Gör |
|---|---|
| `people`, `person` | hela registret, eller en modell med bilder |
| `person_save`, `person_remove` | skapa, ändra, ta bort ur listan |
| `person_image`, `person_photo` | avvisa, ångra eller välj miniatyr, lägg till egen bild |
| `people_queue`, `people_decide` | butiksposter att koppla, och ditt beslut |

**Migrering:** `worker/migrations-catalog/0003_personer.sql` (fem nya tabeller, inga ändringar i befintliga).
**Återställning:** `worker/rollback/catalog-0003_personer.down.sql`.

## Nästa steg

- Låta verifierade butiksbilder ingå i appens bildsökning, när tillräckligt många är granskade för att mäta om den blir bättre.

## Vilka bilder blir referenser i bildanalysen?

`loadReferences` i `worker-bild/src/run.js` använder en bild bara när den säkert visar en enda känd figur:

- Appens egna bilder (`figure_refs`): modellnumret måste finnas i katalogen, vara en figur och ha samma grupp i alla varianter.
- Katalogens bilder: annonsposten måste vara kopplad till en artikel (`candidate` eller `verified`), bilden får inte höra
  till flera artiklar eller vara spärrad, och posten får inte vara en del av ett set, merch eller presentkort.
- Artikeln måste vara en figur. Set och tillbehör ger ingen grupp.

En människa räknas som ryttare bara när artikelnamnet säger ryttare. Ryttare som sålts i set saknar egen artikel, så deras
bilder går inte att koppla. Fler ryttarreferenser kräver därför egna artiklar eller en separat, granskad lista över
bilder som visar en ensam ryttare.
