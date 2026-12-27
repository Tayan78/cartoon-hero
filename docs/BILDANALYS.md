# Bildanalysen (fas 4, steg 3) och de sparade ursprungsvärderingarna

Räknar hästar, föl, ryttare och övriga figurer på annonsernas bilder, i bakgrunden.
Resultatet går in i kalkylen på korten i Inköparen. Notiserna är oförändrade.
Ingen extern AI används: modellerna körs i en egen container utan internetåtkomst.

## Flödet

1. Analyskön (`docs/ANALYSKO.md`) läser texten och lägger bildlänkarna i `image_jobs`.
2. Tjänsten `loppis-bildanalys` (`worker-bild/`) tittar i kön varje minut, och väcks direkt av analyskön
   när en brådskande annons kommer. Hur länge en annons får vänta styrs av prioriteten, se nedan.
3. Tjänsten hämtar bilderna, bara från marknadsplatsernas egna bildservrar, och skickar dem till containern.
4. YOLOX-m hittar figurerna. DINOv2-small jämför varje figur med referensbilderna och avgör om den är
   häst, föl, människa eller annat.
5. Antalen sparas, bildlänkarna töms och containern stängs av. Bilderna sparas aldrig.

Tradera: högst tio bilder. Vinted och Blocket: en bild. Samma bilder analyseras aldrig två gånger.

Tjänsten är skild från bevakningen och delar bara databas med den. Ett fel här, även vid deploy,
kan varken fördröja eller stoppa sökningar och notiser.

## Prioriteten (`imageClass` i `worker/src/analysis.js`)

| Prioritet | Annonser | Längsta väntan tills containern startar |
|---|---|---|
| direkt | Fast pris eller köp nu med tydliga partisignaler (gruppen parti, minst tre djur i texten, Granska först eller egen tillagd) | ingen |
| normal | Övriga relevanta annonser, även auktioner som slutar inom ett dygn | tre minuter |
| lag | Rena auktioner med mer än ett dygn kvar | 30 minuter |

`next_at` är senaste start. När containern ändå är igång följer alla väntande annonser med, i prioritetsordning
och därefter nyast först. Bevakningen väntar aldrig: väckningen sker i analyskön, efter att texten sparats.
Gränserna gäller så länge dygnstaket räcker.

Varje start räknas i `usage`: `bild_starter` (antal) och `bild_start_sek` (tid från bokning till läsklar
container). Drift visar dem med svarstiden per prioritet, från upptäckt till läst bild, det senaste dygnet.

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
`IMAGE_DAILY_SECONDS` i `worker/src/limits.js`. Annonserna får högst 1 500 av dem, resten är reserverat för
[Snabbvärdera](SNABBVARDERA.md). Per månad (31 dygn) mot det som ingår i Workers Paid:

| | Som mest | Ingår |
|---|---|---|
| Minne | 17,2 GiB-timmar | 25 |
| Processor | 258 minuter | 375 |
| Disk | 69 GB-timmar | 200 |

Kostnad utöver Workers Paid vid andra dygnstak, 31 dygn och full last (`imageMonthlyUsd`). Taket är oförändrat 2 000:

| Dygnstak | Kostnad per månad |
|---|---|
| 2 000 s | 0 dollar |
| 2 900 s | 0 dollar (gränsen: sedan tar minnet i det som ingår slut) |
| 4 000 s | 0,26 dollar |
| 6 000 s | 0,72 dollar |
| 10 000 s | 1,69 dollar |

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

## Korten i Inköparen

Varje kort visar vinst i kronor och ROI i procent, infällt. Utfällt visas säkerheten, hela uträkningen, vilka
belopp som är antagna och fälten för dina egna antal.

- Låg säkerhet märks **Osäkert** redan infällt. Vinst på ett bud visas som "vid nuvarande bud", utan färg.
- **Antalen stämmer** bekräftar, **Spara rättelse** ändrar. Kortet räknas om direkt.
- `analysis_corrections` är en logg: varje rättelse sparar dina antal bredvid systemets antal, säkerhet, vinst och
  version vid samma tillfälle. Rader ändras aldrig; Ångra lägger till en rad.
- Systemets egen bedömning och ursprungsvärderingen påverkas inte av rättelser.
- Urvalets bedömning av annonsen (parti, enstaka …) visas fortfarande först när du märkt den.

## Mätningen

Inköparen → Uppföljning räknar dina bekräftelser och rättelser mot systemet, per källa och säkerhet. Mål före nästa
steg, på minst 100 annonser inklusive Tradera:

- **Nästan rätt** i minst 85 %: hästar och föl tillsammans på en när, eller 10 %.
- **För hög vinst** i högst 10 %: mer än en hästs schablon över vinsten med dina antal.

## Inga köpnotiser på låg säkerhet

Inga vinstbaserade notiser finns. `mayNotify` i `lib/lotvalue.js` är den enda tillåtna grinden om de byggs: låg eller
okänd säkerhet, bud och förlust ger alltid nej. Svaret sparas i ursprungsvärderingen, så att träffarna kan
utvärderas innan något skickas.

## Lösa ryttare (undersökt, inte byggt)

I dag blir en ryttare som inte sitter på en häst "övrig människa", 0 kr. Försök med de 180 referensbilderna av människor
(47 modeller, varav tre ryttare: 13455, 13456 och 13459 med 16 bilder), där den testade bilden togs bort:

| | Ryttare hittade | Andra människor som felaktigt blev ryttare |
|---|---|---|
| Modellen finns bland referenserna | 16 av 16 | 2 av 164 |
| Modellen saknas bland referenserna | 5 av 16 | 5 av 164 |

- Närmaste bild gav rätt modell i 141 av 168 fall. Ryttare går alltså att känna igen som **modeller**, men det finns inget
  allmänt "ryttarutseende" att lita på.
- Bilderna är butiks- och annonsbilder av en figur. Resultatet i röriga partibilder är inte mätt.
- De flesta ryttare säljs i set och saknar egna referensbilder: Siiri 42111, Roosa 42112, Jemina 42113, Alina 42358,
  Krisella 40187, Roni 40188, Anni 42002, Aada 42020, Peppiina 42021, Paula 42035, Vilma 42039 och 42363, Elina 42056,
  Eerika 42093, Moona 42419 och Mia 42518. Horse Club: Hannah, Sofia, Lisa och Sarah.
- Namnen finns i registrets finska alias och pekar ut ett set. Ensamma i en rubrik är de för vanliga för att räknas som
  ryttare; tillsammans med "ratsastaja" eller setets nummer är de säkra. Mari 13435 och Teemu 13449 är ridlärare.

Förslag: klipp ut ryttarna ur setens bilder, låt dig godkänna dem i produktregistret och räkna en lös
ryttare bara när en godkänd modell är närmast med marginal. Mät på dina rättelser innan de får ge 75 kr.

## Driftsättning och avstängning

- Deployas av `.github/workflows/deploy-bild.yml`, skilt från bevakningen. Cloudflare-nyckeln i GitHub behöver
  även behörigheten **Containers: Edit**. Saknas den går bara den här deployen fel.
- Drift → Inköparen · Automatisk värdering → Bilder av stänger bildanalysen. Texten analyseras som förut.
- Tabellerna tas bort med `worker/rollback/0034_lot_images.down.sql`. Exportera `analysis_forecasts` först:
  den går inte att räkna fram i efterhand.
