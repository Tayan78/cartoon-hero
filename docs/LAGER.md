# Lagerhantering, etapp 1

Exemplar med eget id (S00001), plats, mottagning av partier, inventering,
annonskopplingar, order med reservation, uppgifter för avpublicering och import
av exporten från Tradera och Vinted. Allt testat med syntetiska data.

## Sidorna i appen

Lager har fyra flikar. Allt annat är en egen sida med bakåt överst, och telefonens svep bakåt går samma väg.

| Flik | Visar |
|---|---|
| Lådor | Sök, en rad per låda (antal och vad som ska fotas), Utan låda, och Mer: alla figurer, foto, inventering, stall och fordon, reservdelar, import |
| Partier | Inköpen efter nästa steg |
| Order | Ett packkort per order med bild, låda och pris. Packad, sedan Skickad |
| Reda ut | Annonser att ta bort, Vinted-köp utan figurer och övrigt att kolla |

**Vinted-köp utan figurer:** Vinted säger inte vilka figurer ett paketköp gällde. Öppna köpet, bocka för annonserna och spara. Servern (`solve_sale`) skapar ordern, fördelar priset efter annonspriserna, stänger uppgiften och säger till om annonser behöver tas bort på Tradera. Köp äldre än fem dagar räknas som skickade direkt.

## Vad som återanvänds

- **Inköp** (`purchases`) är partiet. Nytt inköp sparas med samma `purchase_save`
  som Inköp-vyn. Partiet får sitt batch-ID (P-2026-042) först vid första mottagningen.
- **Databasen** är samma D1 i workern `loppis-bevakning`, via samma väg som
  Verksamheten: appen → `/api/marketdata` (`action: "inventory"`) → `lib/purchases.js`
  → worker `/data/inventory`. Samma app-token, ingen ny inloggning.
- **Appens vyer, stilar och flikar**: Lager är en vy under Hem, som Verksamheten.
- **Testerna** använder samma falska D1 (node:sqlite) och röktestet samma Playwright.

## Ändrade filer

| Fil | Vad |
| --- | --- |
| `worker/migrations/0022_inventory.sql` | Ny migrering (bara tillägg) |
| `worker/rollback/0022_inventory.down.sql` | Återställning (ligger utanför migrations så att den aldrig körs automatiskt) |
| `worker/src/inventory.js` | Mottagning, fördelning, lager, flytt, inventering, annonser, order, retur, uppgifter, partivy, startsida |
| `worker/src/inventory-import.js` | Import: klassning, förhandsgranskning, import, ångra, låda för låda |
| `lib/inventory/alloc.js` | Fördelning i hela ören |
| `worker/src/data.js`, `lib/purchases.js`, `api/marketdata.js` | Ny väg `inventory` |
| `public/lager.js`, `public/xlsx.js` | Lagervyn och xlsx-läsaren (utan bibliotek) |
| `public/index.html`, `public/app.js`, `public/styles.css`, `public/sw.js` | Vyn, startsidekortet, stilar, v113 |
| `test/inventory.test.js`, `test/helpers/*`, `scripts/smoke.mjs` | Tester |

## Migrering och återställning

Migreringen ligger i `worker/migrations/` och körs av deploy-flödet
(`wrangler d1 migrations apply loppis --remote`) när den mergas till master.
Innan dess visar appen inget lagerkort, och Lager säger "Lagret är inte aktiverat än".

Den lägger bara till: nya tabeller, två kolumner på `purchases` (`batch_code`,
`closed_at`) och index. Inga befintliga rader ändras eller tas bort.

**Säkerhetsnät:** D1 har Time Travel, som alltid är på och är gratis. Databasen kan
återställas till valfri minut de senaste dagarna utan att du tagit någon kopia:
`npx wrangler d1 time-travel restore loppis --timestamp=<tid före merge, ISO 8601>`.
Vill du ha en egen kopia också: `npx wrangler d1 export loppis --remote --output backup-före-lager.sql`
(lägg den aldrig i repot, det är publikt).

**Återställ bara lagret** (behåller allt annat som hänt efter merge):

1. `npx wrangler d1 execute loppis --remote --file worker/rollback/0022_inventory.down.sql`
2. `npx wrangler d1 execute loppis --remote --command "DELETE FROM d1_migrations WHERE name = '0022_inventory.sql'"`
3. Flytta tillbaka `worker/migrations/0022_inventory.sql` ur `worker/migrations/`
   (annars körs den igen vid nästa deploy).

Att migreringen går att köra, backa och köra igen testas i `test/inventory.test.js`.

## Startlager från appens annonser

Lager → Import → **Från appens annonser** (`worker/src/inventory-ads.js`). Varje annons
som publicerats från appen blir ett exemplar med titel, modell, första bilden och inköp.

- API-annonser kopplas med sitt Tradera-ID. ProLister-annonser matchas mot dina
  annonser på Tradera med exakt samma rubrik.
- Sålda annonser (enligt dina Tradera-försäljningar eller Inköp) hoppas över.
- Utan säker träff blir raden osäker och hoppas över, om du inte kryssar i att
  skapa exemplaren ändå (då utan annonskoppling).
- Kostnaden fördelas i annonsens inköp och är preliminär tills partiet stängs.
  Annonser utan inköp hamnar i INGÅENDE-LAGER-2026 med okänd kostnad.
- Exemplaren får ingen plats. De syns under filtret Utan låda.
- Hämtningen kan köras igen: en annons blir aldrig två exemplar.

**Övriga Tradera-annonser** (skapade utanför appen): knappen "Hämta övriga
Tradera-annonser" lägger dina aktiva annonser utan exemplar i Låda för låda.
Där bekräftar du antal och låda, så skapas exemplaren i INGÅENDE-LAGER-2026 och
kopplas. Sålda och annonser som redan har exemplar tas inte med.
Lådan är valfri. "Lägg in alla utan låda" skapar ett exemplar per annons utan plats;
platsen ges senare under Lager → Lådor → Utan låda.

**Vinteds dataexport** (index.html ur zip-filen från Vinted): läses i telefonen
(`public/vinted-export.js`). Annonserna, som standard bara Schleich, läggs i Låda för
låda. Annonserna säger inte vilka som är sålda. Väljs även exportens Beställningar
stäms de av mot dina slutförda försäljningar där (samma rubrik, såld efter uppladdning,
avbrutna räknas inte, köparens namn läses aldrig). Annars används Vinted-försäljningarna
i Verksamheten.

**Bilder ur Vinteds zip-fil**: välj hela zip-filen (den behöver inte packas upp).
`public/zip-read.js` läser bara innehållsförteckningen och de bilder som behövs
(`photos/<annons-ID>/`, lägst nummer först), så filens storlek spelar ingen roll.
Bara exemplar kopplade till en Vinted-annons och utan bild får bild; befintliga bilder
skrivs aldrig över. Bilden skalas ned till högst 1200 px och sparas i R2 som
`inv/vinted/<annons-ID>.jpg` (samma dygns- och lagringsspärrar som annonsbilderna).
Inget annat ur exporten lämnar telefonen.

**Bilder från Tradera**: för Tradera-exemplar utan bild hämtar workern annonsdetaljen
(`GET /v4/items/{id}`, räknas i användningen som `tradera_item`), tar första bilden och
kopierar den till R2 som `inv/tradera/<annons-ID>.jpg`, så den finns kvar när annonsen
är borta. Samma regler: bara exemplar utan bild, inget skrivs över.

## Etapp 2: Tradera-försäljning till lagret

Dina Tradera-ordrar hämtas redan till bokföringen (`own_sales`, varje natt, när appen
synkar och med länken **Hämta nu** under Lager → Order).
Varje gång de sparas körs `syncTraderaSales` (`worker/src/inventory-sync.js`):

- En ny Tradera-order vars annonser finns i lagret med exemplar blir en lagerorder
  (status reserverad, ordernumret från Tradera). Flera annonser i samma order blir en
  order med flera rader.
- Annonsen markeras såld. Samma exemplar på Vinted spärras och får uppgiften
  **Ta bort annonser** under Reda ut.
- Går exemplaret inte att reservera (saknas, redan reserverat) skapas en
  **Utred**-uppgift med förklaring, en gång per order.
- Annonser som redan har en order (registrerad för hand) hoppas över. Försäljningar
  äldre än 30 dagar före lagrets start räknas som historik och hoppas över.
- Fel i lagerdelen stoppar aldrig bokföringens hämtning.
- Migrering 0023 lägger till `inv_tasks.note` (additiv).

### Vinted via Gmail-importen

Vinted-försäljningarna kommer in när Vinted-mejlen ("Du har sålt en artikel på
Vinted") importeras i Verksamheten (`sales_import`, datum, rubrik, pris, ref; aldrig
köparen). Direkt efter importen körs `syncVintedSales`:

- Mejlen saknar annons-ID. Står ett lager-ID i rubriken (" – S00342", från Vinted-kön)
  väljs den enda aktiva Vinted-annonsen för just det exemplaret. Annars jämförs rubriken
  med dina Vinted-annonser i lagret (skiftläge och mellanrum spelar ingen roll). Annonsen
  måste vara aktiv, ha exemplar och vara publicerad senast försäljningsdagen. Flera
  möjliga, motstridiga eller avklippta ID blir en Utred-uppgift med möjliga exemplar och
  låda; den äldsta väljs aldrig som gissning. Se [VINTED.md](VINTED.md).
- Träff: lagerorder (kanal vinted, `source_ref = sales:<id>`). Samma figur på Tradera
  får uppgiften Avpublicera.
- Vinted kräver att du skickar inom 5 dagar. Försäljningar äldre än så markeras som
  skickade direkt, så att den månatliga importen inte lämnar gamla order att packa.
- Paketköp ("Bundle med 3 artiklar") säger inte vilka figurer det gällde. De blir en
  Utred-uppgift: välj vilka figurer som såldes under Reda ut (`solve_sale`).
- Ingen träff: hoppas över (oftast något som inte ligger i lagret, t.ex. Lego).
- Samma försäljning blir aldrig två order, och fel stoppar aldrig importen.

### Skickade ordrar och utgångna annonser

Körs efter varje hämtning av dina ordrar, varje natt och när Hem frågar Tradera:

- **Skickat på Tradera** stänger lagerordern (`closeShipped`), när alla annonser i ordern är skickade där.
- **Utgången osåld** blir `avslutad` i lagret (`syncTraderaListings`). Exemplaret visas i Lager-filtret **Utgångna på Tradera** och räknas på Hem. En aktiv Vinted-annons påverkar inte det.
- **Omlagd** med samma rubrik kopplas till ett exemplar som väntade, ett exemplar per annons. Har annonsen fotats med lager-ID kopplas den av importen i stället. Är rubriken ändrad kopplar du för hand.

Underlaget är dina egna annonser i `listings`. Hämtningen lägger aldrig ut eller ändrar något på Tradera.

#### Starta om på Tradera

Lager → Utgångna på Tradera: markera figurerna (högst 25) och tryck **Starta om på Tradera**. Appen hämtar priset från Tradera, visar vilka annonser det gäller och frågar. Inget startas om automatiskt. Koden ligger i `lib/relist.js` (`relist_plan` och `relist` i `api/campaign.js`).

- Tradera lägger upp annonsen igen med nytt annons-ID (`POST /v4/listings/items/{id}/restart`). Den måste vara avslutad, osåld och ha omstarter kvar. Annars visas Traderas förklaring.
- Lagret prövas precis före varje omstart (`relist_plan`). Figurer som är sålda, reserverade eller utlagda på en annan kanal hoppas över. Ett paket startas bara om när alla figurer i det är lediga.
- Den nya annonsen kopplas till samma figurer när den syns på Tradera. Syns den inte än ligger figuren kvar i listan. Nattens hämtning kopplar den på rubriken, eller så trycker du igen.
- Samma annons startas aldrig om två gånger. Tappas svaret slås den nya annonsen upp i Traderas historik (`GET /v4/items/{id}/restarts`). Hittas den inte stannar körningen och du får titta i Mina annonser.

## Etapp 3: foto från kameran

Öppna ett exemplar under Lager och tryck **📷 Ta foto** (eller **Ta nytt foto**).
Kameran öppnas direkt. Bilden skalas ned i telefonen till högst 1200 px, sparas i R2
som `inv/items/<id>-<tid>.jpg` (samma dygns- och lagringsspärrar som annonsbilderna)
och ersätter exemplarets bild. Den gamla bilden står kvar i historiken. Fotolänken
finns kvar under "Fotolänk" för den som vill klistra in en adress.

## Regler som garanteras i workern

- **Kostnad i hela ören.** Partiets kostnad delas jämnt. Resten går till de första
  exemplaren i id-ordning (stabilt). 1 299 kr på 65 st blir 30 × 19,99 och 35 × 19,98.
- **Noll exemplar** stoppas. Kostnaden är **preliminär** tills partiet stängs.
- **Mottagnings-ID** gör att samma mottagning två gånger inte skapar dubbletter.
- **Rättelser** sparas i historiken (`inventory_events`). Om de ändrar kostnaden för
  redan sålda exemplar visas vilka och hur.
- **Reservation**: ett unikt index tillåter bara en aktiv reservation per exemplar.
  Hela ordern skrivs i en transaktion. Krockar stoppar hela ordern och visar vilka exemplar.
- **Försäljning** markerar den sålda annonsen. Andra aktiva annonser med samma
  exemplar spärras lokalt och får en uppgift "avpublicera". Uppgiften stängs först
  när du bekräftat att annonsen är borttagen hos kanalen.
- **Avbruten order** frigör exemplaren men återpublicerar inget.
- **Retur** blir säljbar först efter godkänd kontroll med plats.
- **Import** med samma fil två gånger skapar inget nytt. Osäkra rader hamnar i
  granskning. Sålda annonser återaktiveras aldrig. En import kan ångras; det som
  använts sedan behålls.

## Tester

- `npm test`: 262 tester, alla gröna. Varav 17 i `test/inventory.test.js` för
  acceptanstest 1 till 7, migrering upp och ner, samtidiga order, inventering,
  startsidan och xlsx-läsaren.
- `node scripts/smoke.mjs`: appen i Chromium i iPhonebredd (390 px) mot den riktiga
  lagerlogiken i en tom testdatabas. Kör hela vägen från Nytt inköp till Skickad.
  Acceptanstest 8: ett inventeringsutkast överlever omladdning. Kontrollerar
  också att ingen vågrät rullning uppstår.

## Gå igenom i telefonen: från Nytt inköp till Skickad

1. **Lager → Partier → Nytt inköp.** Skriv vad, pris, var och antal om du vet det. Spara.
   Blev det fel: öppna partiet och tryck **Ta bort inköpet**. Det går så länge inköpet är
   tomt. Finns det figurer, påsar, delar, annonser, historik eller ett kvitto säger appen
   vad som hindrar (`purchase_delete`, `deleteBlock` i `worker/src/inventory.js`).
2. **Ta emot partiet.** Räkna ner figurerna, välj låda och tryck **Klar**. Du får antalet,
   lådan att märka, batch-ID och id-serien (S00001 till S00065).
3. **Lager.** Sök eller filtrera. Bocka i exemplar, skriv ny plats och tryck
   **Flytta markerade**. 🏷️ **Etiketter** skriver ut id, modell och plats.
   Tryck på ett exemplar för modell, skick, fotolänk och historik.
4. **Koppla annons.** Bocka i exemplaren i annonsen (ett eller ett paket), välj
   kanal och skriv annons-ID. Om ett exemplar redan ligger i ett paket varnar appen.
5. **Order → Registrera en försäljning själv.** Kanal, ordernummer och en rad per annons.
   Exemplaren reserveras direkt.
6. **Reda ut.** Ta bort annonserna som listas hos Tradera eller Vinted och tryck
   **✓ Borttagen**.
7. **Order → öppna ordern.** Plocklistan är sorterad efter plats. Bocka av, tryck
   **Packad** och sedan **Skickad**.

## Manuellt i etapp 1

- Ta bort annonser hos Tradera och Vinted (appen visar uppgiften, du bekräftar).
- Registrera försäljning för hand eller med importen. Ingen automatisk hämtning
  från kanalerna kopplas till lagret än.
- Koppla exemplar till befintliga annonser (låda för låda efter import).
- Foto är en länk till egen bild. Uppladdning från kameran finns inte här än.
- Köra migreringen i produktion och den riktiga importen (utanför etapp 1).

## Begränsningar

- Den riktiga exportfilen "Tradera och Vinted export 2026-12-19.xlsx" fanns inte.
  Importen är byggd efter specifikationens kolumner och testad med en syntetisk fil.
  Kolumnnamn som avviker i den riktiga filen hamnar som "fel" i förhandsgranskningen
  och kräver en liten justering i `worker/src/inventory-import.js`.
- Etiketterna skrivs ut via webbläsarens utskrift, utan streckkod (medvetet).

## Mottagning i grupper (inköpsflödet, etapp 1)

Ett parti tas emot i lådor i stället för ett enda antal. Byggt för stora partier i
mobilen: du kan bli avbruten och fortsätta senare utan att göra något två gånger.

| Låda | Klass | Vad som skapas | Kostnad |
| --- | --- | --- | --- |
| Premium | A | ett exemplar per figur, först i fotokön | lika på A och B |
| Standard | A | ett exemplar per figur | lika på A och B |
| Tillbehör | B | ett exemplar per sak | lika på A och B |
| Reservdelar | C | antal per artikel, eller en oräknad påse (P042-1) | 0, om du inte reserverat ett belopp |
| Utred | spärrad | antal, inget exemplar förrän du bestämt | ingen förrän den lösts |
| Kassation | D | bara antal | ingen |

**Så går det till:** Partier → partiet → **Ta emot partiet** (eller chippet
"📦 Ta emot" på inköpet i Inköp). Skriv platsen en gång, tryck +, +5 och − per sort,
lägg till reservdelsrader och påsar. **Klar** skapar allt i en transaktion.
**Granska kostnad och lådor först** visar väntat mot räknat och kostnad per exemplar.

Mottagningen kan göras flera gånger (**Ta emot resten** eller **Ta emot fler**). Under
**Ekonomi** finns **Allt är levererat** (inget mer väntas) och **Slutför kostnadsfördelningen**
(stänger partiet, kostnaden är inte längre preliminär).

### Det här kan du hoppa över

- Plats per låda: platsen för allt räcker. 📍 Plats per låda bara när något ligger annorlunda.
- Räkna smådelar: lägg dem i en **oräknad påse** och sortera senare, eller aldrig.
- Kassationsorsak, anteckning och översiktsfoto är frivilliga.
- Belopp för reservdelar: utan belopp får delarna 0 kr och allt går på A och B.
- Foto direkt: exemplaren hamnar i **fotokön** (premium först). "Hoppa över" flyttar ner.
- Annonser som redan skapats i appen återanvänds: välj dem i mottagningen så får de
  inget nytt id, och bilder och kostnad följer med.

### Avbruten mitt i

Utkastet sparas i telefonen direkt och på servern efter 1,5 sekunder ("Sparat").
Laddas sidan om eller tappas nätet: öppna partiet och tryck **Fortsätt ta emot**.
Har en annan enhet sparat en nyare version visas båda och du väljer; ingenting skrivs
över tyst. Bekräftar du två gånger (dubbeltryck, dåligt nät) skapas ingenting dubbelt,
eftersom samma mottagnings-ID används.

### Fortsätta med en påse

Lager → **Reservdelar** → under *Oräknade påsar*: skriv vad du sorterat fram, antal och
plats och tryck **Lägg till i saldot**. Upprepa när du har tid; varje sortering sparas
för sig och dubbelregistreras inte om du trycker igen. När påsen är slut: **Påsen är
tom**. Säljs hela påsen: **Hela påsen såld**, då kan inget mer tas ur den.

### Utred

Utred-figurer syns under Reservdelar. Lös dem till Premium, Standard, Tillbehör,
reservdel eller kassation utan ny mottagning. Blir de exemplar fördelas partiets
kostnad om och appen visar kostnaden före och efter och vilka sålda som påverkas.

### Kontrollera lagervärdet

Öppna partiet. Under kostnaden står **På exemplaren**, **På reservdelarna** och
**Ofördelat**. Summan ska alltid bli partiets totalkostnad. Ofördelat finns bara när
partiet saknar A och B (till exempel bara kassation) tills du väljer **Beslut: förlust**.
Ett rent reservdelsparti lägger hela kostnaden på reservdelarna.

I Verksamheten får en reservdelsförsäljning aldrig figurernas snittkostnad. Utan
koppling till ett parti visas den som "behöver matchas" och räknas inte in i snittet.

### Migrering 0024 och återställning

`worker/migrations/0024_receiving.sql` lägger bara till: kolumnerna `grp` och `class`
på exemplar, `delivered_at`, `parts_cost_ore`, `cost_method`, `loss_decided_at` på
inköp, `summary` och `image` på mottagningar samt tabellerna `inv_bags`,
`inv_qty_moves` och `inv_receipt_drafts`. Befintliga exemplar, inköp, annonser och
försäljningar ändras inte (testat: acceptanstest 8). Gamla partier räknas som förut
(jämnt på alla exemplar) eftersom de saknar grupp.

Återställ bara mottagningen:

1. `npx wrangler d1 execute loppis --remote --file worker/rollback/0024_receiving.down.sql`
2. `npx wrangler d1 execute loppis --remote --command "DELETE FROM d1_migrations WHERE name = '0024_receiving.sql'"`
3. Flytta ut `worker/migrations/0024_receiving.sql` så den inte körs vid nästa deploy.

Time Travel (se ovan) fungerar också.

### Begränsningar i den här etappen

- Bildsökning av delar finns inte i mottagningen; reservdelsrader skrivs med namn.
- "Behöver matchas" pekar på Reservdelar, inte på ett visst parti.
- Intäktsfördelning FIFO för delar och paketförslag kommer i etapp 2.
- Ingen separat produkttabell; artikel är namnet (normaliserat).

## Partier: lista och egna sidor

Listan är grupperad efter vad som ska göras härnäst, med antalet figurer som återstår:

| Grupp | `stage` | När |
| --- | --- | --- |
| Att ta emot | `ta_emot` | inget mottaget, eller färre än väntat och leveransen inte avslutad |
| Att fota | `fota` | figurer mottagna i grupp saknar bildgrupp |
| Att lägga ut | `lagg_ut` | allt fotat, men något är inte godkänt, exporterat eller utlagt |
| Säljs | `salj` | det finns figurer kvar i lagret |
| Klara | `klart` | inget kvar |

Steget räknas alltid fram ur exemplaren av `batchProgress` i `worker/src/inventory-receive.js`
och följer med både `batches` och `batch` som `progress`. Inget steg sparas. Partier utan väntat
antal räknas som mottagna när något kommit. Äldre exemplar utan grupp räknas inte i foto och
utlagt ("Räknas inte för äldre partier").

Ett tryck öppnar partiets egen sida med de fyra stegen och en knapp för nästa steg. Därifrån nås
**Innehåll** (sorter, lådor, alla exemplar, Identifiera, Rätta bort), **Ekonomi** (betalat,
per figur, sålt, kvar att tjäna in, kostnadsfördelningen) och **Ta emot fler**. Varje sida är
en post i historiken, så länken överst och telefonens bakåtsvep går samma väg. Koden ligger i
`public/partier.js`.

**Fel antal.** Räknade du in fler än du köpte frågar partiet: **Ja, 22 stämmer** ändrar det väntade
antalet, **Räkna om** tar bort det som inte finns (bara figurer som varken är sålda eller utlagda,
helst utan bild) och fördelar om kostnaden.

## En låda i taget: guide för första riktiga lådan

Lådor märks med bokstav för kolumn (vänster till höger) och siffra för rad (uppifrån):
A1 överst till vänster, A2 under, B1 till höger. Du kan märka lösa lådor innan hyllorna
finns. Ingen lagerkonfiguration, ingen kapacitet: du avgör själv när en låda är full.

**Innan paketet kommer.** Registrera inköpet (Väntat antal är valfritt, lämna tomt om du
inte vet). Partiet ligger under *Att ta emot*. Pris, frakt och avgifter finns under Ekonomi.
Knappar för leverans, kostnadsfördelning, förlust och foto syns först när något tagits emot.
Att öppna och stänga mottagningen utan att trycka något sparar ingenting.

**Packa upp (mobilen).**

1. Partier → inköpet → **Ta emot partiet**. Appen föreslår första lediga låda
   (A1 i tomt lager; är A1 och A3 upptagna blir det A2). **Byt låda** för nästa kolumn
   eller egen kod. Lådor med innehåll, reserverade varor, påsar eller andras utkast föreslås
   aldrig; väljer du en sådan ändå visar appen innehållet och frågar om påfyllning. Inget
   flyttas. A01 och A1 räknas som samma låda och appen varnar för dubbelbeteckning.
2. Skriv antalet **hästar, föl, ryttare och övrigt**. Mer behövs inte. Övrigt får ingen kategori
   och ryttare blir oidentifierade. Namn på ryttare, premium och fler sorter ligger hopfällt och
   kan lika gärna fyllas i när du fotar, se [Kategorier och ryttare](#kategorier-och-ryttare).
3. Är lådan full: **Lådan är full, ta nästa: A2** sparar raden och börjar om på noll. Tidigare
   lådor ligger i listan med **Redigera**.
   Annars: **Klar, lägg in 22 figurer**. Allt bokas direkt och en klarsida säger vilken låda som
   ska märkas. Stämmer antalet, eller är det fler än väntat, markeras leveransen som klar. Är det
   färre kommer en fråga: **Resten kommer senare** (partiet ligger kvar under Att ta emot) eller
   **Det var allt, resten finns inte**. Kasserade och utred räknas med i antalet.
   Saknas väntat antal bokas allt direkt, men leveransen står öppen.
   Granskningen (punkt 6) visas bara när något annat behöver ditt beslut: upptagen låda, stall och
   fordon, exemplar från annonser eller en nyare version på en annan enhet.
4. Stall, fordon, reservdelar, oräknad påse, utred och kassation ligger hopfällt längst ned. Det sista räknas
   inte som fotoexemplar.
5. Gå **tillbaka** när du blir avbruten. Allt sparas (rader, aktiv låda, mottagnings-ID). Partiet
   visar *Påbörjad mottagning: A1 (15), A2 (12)* på alla enheter; tryck **Fortsätt ta emot**.
   Står det "bara sparat i telefonen" skickas utkastet när nätet finns.
6. **Granska kostnad och lådor först** visar antal per låda, summa per grupp, övrigt och kostnaden för
   hela köpet, t.ex. 1 801 kr på 35 exemplar: 25 × 51,46 kr och 10 × 51,45 kr.
   Kostnaden fördelas en gång per inköp, aldrig per låda.
7. **Bekräfta mottagning** bokar alla lådor tillsammans. Dubbeltryck och omförsök ger samma
   mottagning. Har en låda fått annat innehåll under tiden stoppas bekräftelsen och du får
   välja påfyllning eller annan låda. Kryssa *Allt är levererat* bara om paketet är slut;
   en full låda betyder aldrig att leveransen är klar.

**Fotografera A1 nästa kväll.** Hem → *lådor väntar på fotografering* (eller Lager → Foto)
→ **A1** → Fortsätt. Appen visar *A1 · 6 av 15 klara · 9 kvar* och var du pausade.

1. Välj vad du har i handen (premium, standard, tillbehör) så att kön visar rätt grupp.
2. **📷 Fotografera S000xx** öppnar den vanliga annonskameran med lager-ID och inköp
   ifyllt. **Spara och ta nästa** sparar bildgruppen i telefonen, kopplad till exemplaret,
   och går tillbaka till lådan. Uppladdningen fortsätter i bakgrunden; misslyckas den visas
   ⚠️ och den försöker igen. Inga nya exemplar skapas.
3. **Pausa** visar t.ex. "6 klara, 9 kvar. Håll de fotograferade åtskilda i lådan." Lägg en
   avdelare eller påse. Hoppade exemplar kommer tillbaka sist i kön.
4. **Klar med A1** visar hur många annonsutkast som kan granskas på datorn och hur många
   som väntar på synk. Ställ tillbaka A1 på samma ställe.
5. På datorn: annonserna ligger under Annonser → Granska med lager-ID:t i inställningarna.
   Importen till lagret återanvänder samma exemplar.

Fotostatus skiljer på *inget foto*, *bara lagerfoto* (räknas inte som klart), *bildgrupp
laddas upp*, *bildgrupp klar*, *redo att granska* och *publicerad*. Reserverade exemplar
ligger utanför kön och räknas aldrig som fotograferade.

**Förlust.** Beslut om total förlust erbjuds bara när allt är kasserat, Allt levererat är
markerat och inga exemplar, delar, påsar eller utredningar finns. Det kräver en
uttrycklig bekräftelse.

**Teknik.** Ingen ny migrering: lådrader sparas i `inv_receipt_drafts` (utkast, version 2)
och som plats på exemplaren. Äldre utkast med en plats för allt läses om till lådrader
utan att något antal försvinner, och äldre anrop med `groups` fungerar som förut.
Lådlogiken ligger i `public/boxes.js` och används av både appen och workern. Fotostatus
läses från `ads` (annonser med `settings.inv_item`) och kräver att annonserna sparas i
databasen (inställningen *Annonser i databasen*).

## Stall, byggnader och fordon (P1)

**Vid mottagning.** Under *Stall och fordon* lägger du till ett *Stall och byggnader* eller
ett *Fordon* per styck. Varje post blir ett eget exemplar med lager-ID i samma parti. Plats
är valfri: en egen kod som `STALL-1` går bra, och ingen bokstavskolumn reserveras. Modell
och kompletthet får vara okänt. Allt börjar som **Ej kontrollerat**. Stall räknas inte i
lådans räknare och inte i fotokön, så resten av lådorna kan fotograferas direkt.

**Budkalkyl och kostnad hålls isär.** För varje stall väljer du om det var *med i
budkalkylen*, *inte med* eller *okänt*. Det är ett faktum om köpet. Fördelningen är en
egen sak:

- *Med i budkalkylen* ger lika andel som övriga exemplar, alltså befintlig metod.
- *Inte med* eller *okänt* ger också en andel, men fördelningen markeras **preliminär**.
  Den förblir preliminär även när kostnadsfördelningen slutförs, tills du väljer
  *Fastställ: lika andel som övriga* på stallet.
- Inget stall får automatiskt 0 kr. Inköpskalkylen (pris, frakt, avgifter) ändras aldrig.

Granskningen visar påverkan före bekräftelse, till exempel *Med 1 stall/fordon: 5
exemplar à 100 kr · utan: 4 à 125 kr*.

**Arbetskön** finns under Lager → Stall och på startsidan som *n stall/fordon väntar på
genomgång*. Ordningen är Ej kontrollerat, Saknar delar och sist Klar.

- Skriv modell, benämning, kompletthet, plats och historik. Ett tidigare pris som
  400–500 kr skrivs som historik och förifylls aldrig som värde.
- *Saknade delar* är en lista. Lägg till en del så flyttas stallet till Saknar delar.
- *Montera reservdel ur lagret* tar delen ur det lösa saldot, äldsta partiet först, och
  stryker den ur listan över saknade delar. En åtgärdsnyckel gör att ett dubbeltryck tar
  delen en gång. Uttaget pekar på stallet, så samma del kan aldrig vara både lös och
  monterad. Saldot kan inte bli negativt.
- *Klar* går bara när listan över saknade delar är tom. Då hamnar stallet i fotokön för
  sin plats (📷 Fotografera).

**Gamla stall.** Välj *Registrera stall eller fordon* och sedan *Ingående lager (okänd
kostnad)*. Stallet hamnar i partiet INGÅENDE-LAGER-2026 med okänd kostnad, inte noll.
Andra partier rörs inte. Du kan också lägga ett stall i ett öppet inköp. Påverkan på
fördelningen visas innan du registrerar. Ett parti vars kostnadsfördelning är slutförd
tar inte emot nya stall i efterhand.

**Förlust.** Ett parti med bara stall har säljbart innehåll och får aldrig beslut om total
förlust (acceptanstest 9).

### Migrering 0025 och återställning

`worker/migrations/0025_large_items.sql` lägger bara till kolumner:

- på exemplar: `check_status`, `completeness`, `missing`, `note`, `calc_status` och `alloc_rule`
- på reservdelsrörelser: `item_id`, plus ett index

Vanliga exemplar har NULL i alla nya kolumner och påverkas inte. Ingen data skrivs om.
deploy-watcher kör migreringen före deploy.

Återställ:

1. `npx wrangler d1 execute loppis --remote --file worker/rollback/0025_large_items.down.sql`
2. `npx wrangler d1 execute loppis --remote --command "DELETE FROM d1_migrations WHERE name = '0025_large_items.sql'"`
3. Flytta ut `worker/migrations/0025_large_items.sql` så att den inte körs vid nästa deploy.

Stall och fordon blir då vanliga exemplar (grupp `stall`/`fordon` finns kvar).
Monteringsuttagen ligger kvar som vanliga uttag ur reservdelssaldot.

### Simulerat och manuellt

- **Simulerat:** tester i `test/large-items.test.js` och acceptanstest 9 i
  `test/receive-boxes.test.js` mot en lokal D1-kopia med alla migreringar. Röktestet kör
  hela flödet i 390 px och en separat desktopsession.
- **Manuellt:** produktionsmigreringen körs av deploy-watcher vid merge. Riktiga stall
  registreras av dig.
- **Ingår inte:** monterade delars eventuella kostnad flyttas inte mellan partier, eftersom
  reservdelar bär 0 kr om inget belopp avsatts. Ingen automatisk prissättning,
  lagerkarta, QR eller paketbyggare.

## Kategorier och ryttare

Mottagningen räknar per kategori: häst, föl, Bayala häst, Bayala föl, ryttare, övriga människor,
övriga djur och tillbehör. Stall och byggnader samt fordon har var sin del, med modell, plats,
kompletthet och anteckning. Allt utom antalet är frivilligt.

- **⭐ Premium** är en egenskap på figuren och går att sätta på alla kategorier utom tillbehör.
  Ryttare har den från början. Kategorin och ⭐ blir de vanliga grupperna premium, standard och
  tillbehör, så prissteg, fotoordning och kostnadsfördelning räknas som förut.
- **Ryttare och övriga människor** väljs med bild i [registret](PRODUKTREGISTER.md#ryttare-och-människor).
  Ett tryck är en figur. **Oidentifierad** går alltid bra, och kan bytas i mottagningen
  (*Identifiera*), vid fotograferingen eller i Lager (filtret *Oidentifierade ryttare och människor*).
- I huvudvyn räknas bara ryttare utan namn. Resten visas som "och 3 med namn".
- Antalet ryttare är alltid summan av raderna, så ingen räknas två gånger.
- Vid bekräftelsen får varje figur ett eget lager-ID med kategori, modell-ID och smeknamn.
  Namnet ligger i ett eget fält och ändrar inte exemplarets titel. Det följer med till
  fotograferingen, annonsens anteckning och annonsens inställningar (`person_id`, `person_name`).
- **Äldre utkast** öppnas som de är. Antal i premium och standard visas som "utan kategori" tills
  du själv flyttar dem. Lager som fanns innan har ingen kategori och ändras inte.

**Utkast efter bekräftelse.** En sparning som redan var på väg kunde tidigare komma fram strax efter
bekräftelsen och lägga tillbaka utkastet. Nu väntar appen in den, servern skriver aldrig ett utkast
vars mottagning är bekräftad, och ett sådant utkast spärrar ingen låda.

**Migrering 0042** (`worker/migrations/0042_kategorier_modell.sql`) lägger till tre tomma kolumner och ett
index på `inventory_items`. Inga rader ändras. Återställning: `worker/rollback/0042_kategorier_modell.down.sql`,
ta bort raden ur `d1_migrations` och återställ koden. Kategori och modell på exemplaren försvinner då,
men grupp, plats och kostnad är kvar. Gå inte tillbaka till äldre kod med en påbörjad mottagning:
bekräfta den först.

## Etapp 4: ekonomi

- **Verksamheten** räknar sålda figurers kostnad från exemplaret när försäljningen är kopplad
  till lagret (Tradera via ordernumret och annonsen, Vinted-mejlen via `sales:<id>`) och alla
  exemplarens kostnader är kända. Övriga försäljningar räknas som förut till snittet.
  Utgående lager = allt som fanns att sälja minus det som sålts, så kronorna går jämnt ut.
  Kortet visar hur många som fått exemplarets kostnad (täckningsgrad) och deras
  realiserade täckningsbidrag (pris − avgift − exemplarets kostnad).
- **Startsidans lagerkort** visar bundet kapital: tillgängligt och reserverat, varav uppskattat
  (partiet inte stängt), och antal exemplar med okänd kostnad (aldrig 0 kr). Dessutom
  kostnadsdatans täckningsgrad, försäljningsgrad 30 dagar (andel av exemplaren som var
  tillgängliga och annonserade vid periodstart som sålts utan retur; "för kort historik" tills
  det finns 30 dagars underlag), lagerålder (median från mottagandet), annonsålder (median från
  första publiceringen) och när kanalstatus senast kontrollerades.
- Tider sparas i UTC och visas i svensk tid. Plocklistan visar exemplarets foto.

## Fortsättning, i prioritetsordning

1. **Etapp 2: kanalerna.** Klar: Tradera automatiskt, Vinted via Gmail-importen.
2. **Etapp 3: foto.** Klar (se ovan). Platser skrivs för hand, ingen QR-skanning.
3. **Etapp 4: ekonomi.** Klar (se ovan).
