# Från mobilfoto till publicerad Vinted-annons (Annonser → Vinted)

Du fotograferar en låda med iPhone och publicerar sedan på Windows, med appen och Vinted sida vid sida. Du sköter själva publiceringen på Vinted. Appen lagrar inga Vinted-uppgifter, använder samma inloggning som förut och publicerar eller ändrar ingenting på Vinted.

## Vägen till kön

1. **Mobilen:** Lager → Foto (eller Hem → Fotografera lådor) → välj låda. Kryssa **Till Vinted**. Valet gäller hela lådan tills du kryssar ur. Fotografera som vanligt. Varje bildgrupp får lager-ID, och annonsutkastet läggs i Vinted-kön när det laddats upp. Rubrik, beskrivning och pris kommer från AI:n som förut.
2. Befintliga annonser kan läggas till under **Annonser → Granska → Lägg i Vinted-kön**.
3. **Datorn:** Annonser → **Vinted** (eller adressen `…/#vinted`). Kön ligger på servern, så den är densamma på mobil och dator.

## Publiceringsvyn

En vara åt gången, i en kolumn, byggd för 480–960 px.

- **Överst:** låda, publicerade, kvar, val av låda och **Visa kö**. Kön visar saknade bilder, saknad lagerkoppling, att texten inte är klar och varor som sålts eller reserverats.
- **Bilder:** huvudbilden först och numrerade miniatyrer. **Spara N bilder** och **Kopiera mappsökväg**.
- **Rubrik:** redigerbar. Raden *På Vinted* visar den färdiga rubriken med ` – S00342` sist, exakt en gång. Om rubriken behöver kortas för att koden ska rymmas inom 80 tecken syns det. Står ett annat lager-ID i rubriken stoppas kopieringen. Grundrubriken på Tradera ändras inte.
- **Kopiera rubrik / beskrivning / pris:** varje knapp kopierar hela det aktuella fältet, även efter redigering. Priset kopieras som bara siffror (129). Knappen visar *Kopierat ✓*. Nekar webbläsaren urklipp markeras texten, så att du kan trycka Ctrl+C. Inga interna uppgifter (låda, kostnad, marginal) följer med. Bara lager-ID:t i rubriken.
- **Välj på Vinted:** förslag på kategori, varumärke, skick och paketstorlek. Du väljer själv på Vinted.
- **Internt:** lager-ID, låda, inköpsparti och modell, och *Ta bort ur Vinted-kön*.
- **Nederst** (alltid synligt): frivillig annonslänk, **Hoppa över** och **Publicerad – nästa**.

Redigeringar sparas automatiskt efter en kort paus. **Hoppa över** flyttar varan sist utan att markera den som publicerad. Överhoppade visas efter de andra, märkta *Överhoppad tidigare*.

## Bilder till Windows

**Första gången:** tryck **Spara bilder** och välj en mapp, t.ex. `C:\Vinted`. Det kräver Chrome eller Edge och säker anslutning. Mappen kommer appen ihåg. Behöver behörigheten ges igen frågar webbläsaren vid nästa tryck.

- Varje vara får en egen undermapp: `C:\Vinted\S00342\01.jpg`, `02.jpg` … Huvudbilden är alltid `01`. Ordningen bevaras, och bilder som inte är JPEG görs om till riktig JPEG (filändelsen byts aldrig bara).
- *1 av 1 sparade* visas först när alla filer skrivits. Saknas en bild står det vilken, inget sparas och du kan försöka igen.
- Gamla numrerade bilder i varans mapp (t.ex. `05.jpg` när det nu är fyra) tas bort, så att de inte följer med av misstag. Andra filer i mappen rörs aldrig.
- **Kopiera mappsökväg:** webbläsaren får inte veta mappens fullständiga sökväg. Skriv den en gång under *Bildmapp och reservlösningar* (t.ex. `C:\Vinted`). Den sparas bara på datorn, och knappen visas sedan.
- **Reserv:** saknas katalogåtkomst, eller nekas den, hämtas en ZIP per vara (`S00342.zip`). Packa upp den innan du laddar upp. Enskilda bilder kan också hämtas en i taget.
- Bilderna hämtas med appens inloggning och bara för varan i kön. Inga nya publika länkar skapas.

## Bekräfta och återuppta

- Kopiering, bildsparning och att Vinted öppnas ändrar ingen status.
- **Publicerad – nästa** sparar exakt den rubrik och det pris som står i appen, kanal, datum, lagerkoppling och den frivilliga länken. Har du ändrat rubrik eller pris direkt på Vinted, rätta det i appen först. Länken kontrolleras, och Vinteds annons-ID sparas när det går att läsa ur länken (`/items/123…`).
- Varan registreras en gång, även vid dubbelklick eller om svaret försvinner i nätet. Appen går vidare först efter lyckat svar. Ett sent andra klick bekräftar aldrig nästa vara.
- Har varan sålts eller reserverats under tiden, eller har den redan en aktiv Vinted-annons, går den inte att bekräfta.
- Stängs datorn efter publiceringen men före bekräftelsen öppnas samma utkast nästa gång, med **Redan publicerad? Bekräfta här**.
- En publicering är ingen försäljning: inga order, kostnader eller resultat skapas.

## När försäljningsmejlet kommer

Gmail-importen är oförändrad och sparar hela rubriken (upp till 200 tecken). Kopplingen görs i `syncVintedSales` med `matchVintedSale` (`public/vinted-ref.js`):

1. **Lager-ID i rubriken:** exakt en aktiv Vinted-annons för det exemplaret ger lagerorder. Det blir reservation, plockplats, uppgift att ta bort andra aktiva annonser, och P&L vid rätt status, med det verkliga priset ur mejlet.
2. **Utan lager-ID** (äldre annonser): en enda exakt rubrikträff. Flera lika annonser blir granskning. Den äldsta används aldrig som gissning.
3. **Granskning** (en Utred-uppgift) skapas vid flera möjliga träffar, motstridiga ID, ett avklippt ID (`… – S003`) eller ett ID utan aktiv Vinted-annons. Uppgiften listar möjliga exemplar och deras låda. Inget reserveras på chans.
4. Paketköp blir en Utred-uppgift, som förut. Samma mejl eller försäljning ger aldrig dubbla order.

Vinted-mejlen innehåller inget annons-ID, så den kontrollen kan inte göras än.

## Tradera

Oförändrat i den här leveransen, enligt arbetsordern. API-publiceringen skickar annonsens eget ID som `ownReferences` och ProLister som `reference`. Annonsen är i sin tur kopplad till exemplaret med lager-ID (`settings.inv_item`), så kopplingen till exemplaret är entydig. Att skicka lager-ID:t direkt kräver först att du kontrollerar vad Tradera och ProLister accepterar, och att export och återimport verifieras.

## Tester

- `test/vinted.test.js`:
  - rubriken (en gång, förkortning, finska tecken, konflikt) och tolkning av länkar
  - kön (lägg till en gång, hoppa över, autospar utan att röra grundrubriken)
  - bilder ur lagringen och ny bilduppsättning
  - bekräftelse vid dubbelklick och omförsök, rättad rubrik och pris, och att det inte blir någon order
  - blockering vid såld vara, befintlig Vinted-annons eller fel lager-ID
  - mejlet för det andra av två lika exemplar väljer rätt vara trots att den första annonsen är äldre
  - samma mejl två gånger
  - avklippt referens, motstridiga ID, paket, lika rubriker utan ID och entydig äldre annons
- `scripts/smoke.mjs`, i en riktig webbläsare med låtsad katalogåtkomst:
  - två exemplar från samma låda markeras *Till Vinted* i fotoflödet
  - en ny datorsession i 600 px
  - Spara bilder (PNG blir JPEG, gammal `05.jpg` tas bort, annan fil orörd)
  - kopiering efter redigering (rubrik med lager-ID, finska tecken, pris)
  - omladdning före bekräftelse, svar som tappas och dubbelklick ger en registrering
  - lång rubrik förkortas
  - nekad katalogåtkomst ger ZIP
  - varan säljs på Tradera medan utkastet är öppet och blockeras
  - ingen vågrät rullning i 480, 600 och 960 px

## Kvar att verifiera

**På riktig Windows-dator:**
- `showDirectoryPicker` i Chrome eller Edge.
- Att behörigheten finns kvar efter omstart.
- Att Vinteds filväljare tar sökvägen i adressfältet och Ctrl+A.
- Urklipp i den riktiga webbläsaren.
- Tiden per annons.

**Vid nästa riktiga försäljning:**
- Att Vinted accepterar rubriken med ` – S00342` och att suffixet följer med i försäljningsmejlet.
- Att numret i annonsen, mejlet och plockordern stämmer.
- Saknas numret i mejlet: notera vad som faktiskt stod där innan matchningen justeras.

**Rubrikgränsen** 80 tecken (`VINTED_TITLE_MAX`) är inte verifierad mot Vinted.

## Migrering och återställning

`worker/migrations/0028_vinted_queue.sql` lägger bara till tabellen `vinted_queue`. Den körs av deploy-flödet vid merge.

Återställning:
1. Kör `worker/rollback/0028_vinted_queue.down.sql`.
2. Ta bort raden i `d1_migrations`, på samma sätt som i [LAGER.md](LAGER.md).

Vinted-annonser som redan bekräftats finns kvar som vanliga annonskopplingar i lagret.
