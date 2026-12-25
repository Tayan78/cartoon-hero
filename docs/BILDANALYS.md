# Bildanalysen (fas 4, steg 3) och de sparade ursprungsvärderingarna

Räknar hästar, föl, ryttare och övriga figurer på annonsernas bilder, i bakgrunden.
Resultatet går in i kalkylen men **visas inte i Inköparen än**. Notiserna är oförändrade.
Ingen extern AI används: modellerna körs i en egen container utan internetåtkomst.

## Flödet

1. Analyskön (`docs/ANALYSKO.md`) läser texten och lägger bildlänkarna i `image_jobs`.
2. Tjänsten `loppis-bildanalys` (`worker-bild/`) tittar i kön varje minut. En omgång startar när fem annonser
   väntar eller när den äldsta väntat 20 minuter, eftersom varje start kostar tid.
3. Tjänsten hämtar bilderna, bara från marknadsplatsernas egna bildservrar, och skickar dem till containern.
4. YOLOX-m hittar figurerna. DINOv2-small jämför varje figur med referensbilderna och avgör om den är
   häst, föl, människa eller annat.
5. Antalen sparas, bildlänkarna töms och containern stängs av. Bilderna sparas aldrig.

Tradera: högst tio bilder. Vinted och Blocket: en bild. Samma bilder analyseras aldrig två gånger.

Tjänsten är skild från bevakningen och delar bara databas med den. Ett fel här, även vid deploy,
kan varken fördröja eller stoppa sökningar och notiser.

## Reglerna (`lib/lotvision.js`)

- Flera bilder av samma parti summeras aldrig. Bilden med flest figurer gäller.
- Säljarens antal i texten går före bilden. Bilden fyller i när texten saknar antal och skiljer ut föl.
- Ryttare (75 kr) räknas från bild bara när en människa sitter på en häst. Övriga människor är 0 kr.
- Säkerhet: `hog` när text och bild är överens, `medel` med en källa, `lag` när de säger olika, vid många
  figurer eller när bilden mest visar andra djur.

## Uppmätt kvalitet

98 annonsbilder från Vinted och Blocket, varav 84 med facit satt för hand. Gränserna är justerade på samma bilder,
så siffrorna är något optimistiska. Tradera-bilder är inte mätta än.

| Mått | Utfall |
|---|---|
| Bilder med häst: rätt antal, högst en fel | 47 av 49 |
| Bilder med häst: exakt rätt | 39 av 49 |
| Bilder med häst: för många | 4 av 49 |
| Bilder utan häst: inga hästar räknade | 31 av 35 |

Kända svagheter: stora högar räknas för lågt, bilder på kartonger och böcker kan räknas som figurer, och en del
andra djur misstas för hästar. Modellen avgör inte om figuren är av märket Schleich.

## Tak och kostnad

Containern (`basic`: 1 GiB minne, 1/4 processor, 4 GB disk) får köra högst 2 000 sekunder per dygn (UTC),
`IMAGE_DAILY_SECONDS` i `worker/src/limits.js`. Per månad (31 dygn) mot det som ingår i Workers Paid:

| | Som mest | Ingår |
|---|---|---|
| Minne | 17,2 GiB-timmar | 25 |
| Processor | 258 minuter | 375 |
| Disk | 69 GB-timmar | 200 |

Tiden bokas innan containern startar och överskottet lämnas tillbaka efteråt. Avbryts en omgång ligger
bokningen kvar. Containern stänger dessutom av sig själv efter 30 sekunder utan arbete och när den bokade tiden är slut.
Skrivningarna räknas mot analysköns tak. Nås ett tak väntar annonserna; efter 48 timmar blir de `for_gammal`.

## Ursprungsvärderingen per annons (`analysis_forecasts`)

En rad per annons sparas när text och bild är klara, eller när bilden inte går att läsa. Raden
innehåller annonsens pris, antal och källa, hela kalkylen, **schablonerna och modellpriserna som användes**,
säkerhet och analysversion. Den skrivs en gång och varken ändras eller gallras: nya priser och nya schabloner
påverkar den löpande kalkylen men aldrig ursprunget. Även annonser utan vinst sparas, med orsaken.

`analysis_forecasts` i API:t visar prognosen bredvid utfallet: inköpet hittas på annonsens id och försäljningarna
på inköpet. Med `bought: true` visas bara köpta annonser. Försäljningarna är bruttobelopp i kronor,
kalkylen är i ören.

## Driftsättning och avstängning

- Deployas av `.github/workflows/deploy-bild.yml`, skilt från bevakningen. Cloudflare-nyckeln i GitHub behöver
  även behörigheten **Containers: Edit**. Saknas den går bara den här deployen fel.
- Drift → Inköparen · Analyskön → Bilder av stänger bildanalysen. Texten analyseras som förut.
- Tabellerna tas bort med `worker/rollback/0034_lot_images.down.sql`. Exportera `analysis_forecasts` först:
  den går inte att räkna fram i efterhand.
