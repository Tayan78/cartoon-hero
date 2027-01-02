# Systemöversikt – Loppisskannern

Allt som får appen att fungera: vilka tjänster som används, vad de gör, var
data ligger, vilka nycklar som behövs och hur det driftsätts. Hemligheternas
*värden* står aldrig här, bara namnen och var de är satta.

```
 iPhone (PWA)                    Vercel                         Cloudflare
 public/*  ──HTTPS──▶  api/*.js (serverless, Node)  ──▶  Worker "loppis-bevakning"
  │  service worker                │                       ├─ D1 "loppis" (databas)
  │  localStorage                  │                       ├─ R2 "loppis-bilder" (bilder)
  │                                │                       ├─ Durable Object "Watcher"
  │                                │                       └─ Cron varje minut
  │                                ├──▶ Google Apps Script ──▶ Google Sheet + Drive
  │                                ├──▶ SerpAPI (Google Lens)
  │                                ├──▶ Gemini (Google AI)
  │                                ├──▶ Tradera REST API v4
  │                                └──▶ Cloud Vision (reserv när Lens saknas)
  └── bilder visas från R2 (r2.dev) eller Drive via /bild/…
 GitHub: kod, tester (Actions), deploy av workern
 Telegram / ntfy: notiser från bevakningen
```

## 1. Appen (frontend)

| Vad | Detalj |
|---|---|
| Typ | PWA (installerad på hemskärmen), ren HTML/CSS/JS utan ramverk |
| Filer | `public/index.html`, `public/app.js`, `public/styles.css`, `public/sw.js`, `public/history.js`, `public/manifest.webmanifest` |
| Service worker | `public/sw.js` cachar appen; `VERSION` höjs vid varje ändring så att telefonen hämtar ny version |
| Lokal lagring | `localStorage`: inloggningstoken, inställningar, valt läge (t.ex. `ads_db`, `capture_kind`, `acc_type`) |
| Inloggning | En gemensam app-token (`APP_TOKEN`) som skickas med varje API-anrop |
| Flikar | Hem, Annonser (Ny/Granska/Klar), Fota (Figur (AI) / Tillbehör / Reservdel), Analytics, Drift (+ Inställningar) |

## 2. Vercel (server-API)

- Projekt kopplat till GitHub-repot `Tayan78/cartoon-hero`. **Merge till `master` = ny produktion** (`https://cartoon-hero-theta.vercel.app`). Varje PR får en förhandsversion.
- `vercel.json`: statiska filer från `public/`, funktioner i `api/*.js` med max 120 s, `/bild/:file` → `api/image`.
- `api/thumb.js`: miniatyrer av egna annonsbilder (160 eller 400 punkter) till listorna. Listor ska använda `thumbUrl` i `public/thumb.js`, aldrig hela foton: några hundra uppackade foton får en iPhone att stänga appen.
- Långa jobb körs vidare med `waitUntil` och kedjar sig själva (selfCall med `x-script-secret`).

| Endpoint | Gör |
|---|---|
| `api/scan.js` | Skanning: Lens → Gemini → Tradera → pris och köpbeslut |
| `api/listings.js` | Annonser: skapa, bilder, commit, lista, uppdatera, godkänn, ta bort, export till ProLister-CSV. Backend Google (standard) eller DB (`backend:"db"`) |
| `api/listing-process.js` | AI-bearbetning av en annons (Lens + Gemini + Tradera) i bakgrunden |
| `api/marketdata.js` | Marknadsdata: nattjobb, säljarinsamling, Schleich-svep, detaljer, topplista, eget konto |
| `api/home.js` | Hem-skärmens siffror (SerpAPI-saldo, försäljning, topplista) |
| `api/catalog.js` | Modellkatalogen: din Schleich-katalog med försäljningsdata, CSV och Sheets-länk |
| `api/catalog.js` `registry` | Produktregistret: sök, produktkort, priser per land, titlar, granskning och modellförslag (se PRODUKTREGISTER.md) |
| `api/campaign.js` | Kampanjverktyget: dina aktiva Tradera-annonser, prissänkning i klump, logg och Ångra. Även omstart av utgångna annonser från Lager (`lib/relist.js`) |
| `api/seller.js` | Säljaranalys via Tradera |
| `api/save.js` | Spara skanning/lager till Google Sheet |
| `api/image.js` | Proxy för Drive-bilder (ger filändelse till ProLister) |
| `api/ping.js` | Hälsokontroll av nycklar och tjänster |

**Miljövariabler i Vercel** (Settings → Environment Variables):

| Namn | Till |
|---|---|
| `APP_TOKEN` | Appens lösenord, delas med workern |
| `APPS_SCRIPT_URL`, `APPS_SCRIPT_SECRET` | Google Apps Script-webbappen |
| `DATA_URL` | Workerns adress (`https://loppis-bevakning.loppis.workers.dev`) |
| `SERPAPI_API_KEY` | Google Lens via SerpAPI |
| `GEMINI_API_KEY` | Gemini |
| `TRADERA_APP_ID`, `TRADERA_APP_KEY`, `TRADERA_PUBLIC_KEY` | Tradera API och inloggning mot ditt konto |
| `GOOGLE_VISION_API_KEY` | Bildsök som reserv när Lens saknas |
| Valfria | `GEMINI_MODEL`, `GEMINI_FALLBACK_MODELS`, `*_USD` (kostnadsberäkning), `TRADERA_BASE_URL`, `MOCK=1` (testläge utan nycklar) |

## 3. Cloudflare (Workers Paid, 5 USD/mån)

Worker `loppis-bevakning` (`worker/`, konfig i `worker/wrangler.toml`).

| Del | Namn | Används till |
|---|---|---|
| Worker | `loppis-bevakning` | Data-API `/data/*` (läses/skrivs av Vercel med `APP_TOKEN`) |
| D1 (SQLite) | `loppis` | Marknadsdatabasen + annonser i DB-läge |
| D1 (SQLite) | `schleich` (binding `CATALOG`) | Din Schleich-katalog – appen läser den bara (Modeller, kontroll av modellnummer i Fota) |
| R2 | `loppis-bilder` | Annonsbilder, publika via `IMAGE_BASE` (`pub-…r2.dev`) så att ProLister kan hämta dem |
| Durable Object | `Watcher` | Bevakning av nya Köp nu-partier (Miniatyrer & leksaksfigurer) |
| Cron | `* * * * *` | Startar om bevakningstimern om den stannat |
| Worker-route | `/go/<id>?l=fi` | Finlandssajtens köpknapp: räknar klicket (`site_clicks`) och skickar vidare till annonsen på Tradera. Öppen (ingen token), bara länkar till tradera.com |
| Pages | `figuuritalli` | Finlandssajten **Lelutalli** på `lelutalli.fi` (domänen registrerad hos Nordweb, DNS hos Cloudflare). Statiska sidor, ingen kostnad per besök |

**Tabeller i D1** (migrations `0001`–`0012`, körs automatiskt vid deploy):
`sellers`, `listings` (Tradera-annonser), `price_history`, `runs` (körlogg/Drift), `usage`, `products`, `listing_products`, `listing_snapshots`, `categories`, `purchases` (inköp), `own_items`, `own_sales` (din försäljning), `app_secrets`, `ads` (appens annonser i DB-läge), `exports` (sparade ProLister-filer), `campaigns` + `campaign_items` (priskampanjer). Mer i [DATABAS.md](DATABAS.md).

**Kostnadsspärrar** (så att det aldrig blir överdebitering):
- `DAILY_WRITE_BUDGET` – max 1 000 000 radskrivningar/dygn i D1
- `R2_MAX_BYTES` – max 7 GB annonsbilder i R2 (gratisnivån är 10 GB)
- `R2_DAILY_PUTS` – max 3 000 uppladdningar/dygn

**Hemligheter i workern** (sätts av GitHub vid deploy): `APP_TOKEN`, `TRADERA_APP_ID`, `TRADERA_APP_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `NTFY_TOPIC`, `NTFY_TOKEN`. Vars: `APP_URL`, `IMAGE_BASE`.

## 4. Google (Apps Script, Sheet, Drive)

- **Apps Script** (`apps-script/Code.gs`, klistras in manuellt i script-editorn – deployas inte automatiskt). Webbapp som Vercel anropar med `APPS_SCRIPT_SECRET`.
- **Google Sheet**, flikar: `Annonser` (annonsflödet i Google-läget), `Lager` (godkända annonser), `Skanningar` (logg från skannern).
- **Google Drive**: bilder till skanningar och annonser (en mapp per annons).
- **Tidsstyrda triggers**:
  - `nightly` kl 03 varje natt → anropar Vercel `api/marketdata` (säljarinsamling, Schleich-svep, detaljer, egna ordrar).
  - `processQueue` varje minut medan det finns annonser i kö.

## 5. Externa API:er

| Tjänst | Används till | Kostnad |
|---|---|---|
| **Tradera REST v4** (`api.tradera.com`) | Säljares annonser, sök, objektdetaljer, ditt kontos ordrar (token-inloggning) | Gratis, med anropsgräns |
| **SerpAPI** (`serpapi.com`) | Google Lens-bildsök på huvudbilden | Per sökning (saldo på Hem) |
| **Gemini** (`generativelanguage.googleapis.com`) | Identifiera föremål, skriva rubrik/beskrivning | Per token |
| **Cloud Vision** | Reserv för bildsök utan SerpAPI | Per bild |
| **Telegram** / **ntfy.sh** | Push-notiser från bevakningen | Gratis |
| **ProLister** | Tar emot CSV-exporten och lägger upp på Tradera (manuell import) | Eget abonnemang |

Läget **Tillbehör** i Fota anropar ingen av de betalda tjänsterna. Det gör inte **Reservdel** heller (se nedan).

### Reservdelar (Fota → Reservdel)

Fotot jämförs med bilderna ur Schleichs byggbeskrivningar (2 871 delar) med en bildmodell
(DINOv2-small, int8, ONNX) som körs i Vercel-funktionen (`lib/partmatch.js`, beskärning i
`lib/partcrop.js`). Ingen kostnad per anrop. Modell, index och dellista ligger publikt i R2-bucketen
**`schleich-delar`** (`https://pub-7607bf54ec084c489b00232d97f280fd.r2.dev`): `parts/<artikelnummer>.png`
(bilderna som visas i Granska) och `partmatch/` (`current.json` pekar ut versionen av `model-<v>.onnx`,
`index-<v>.bin/.json` och `parts.json`). Allt byggs i Schleich-databasen (`C:\Schleich\export`,
`scripts/build_part_index.py`).

- Granska visar de fem närmaste delarna med bild, artikelnummer och set. **Godkänn är spärrat tills du valt
  del** (eller skrivit artikelnummer/setnummer/namn i sökrutan → `part_lookup`). Valet fyller i rubrik och text.
- Ditt val sparas som `confirmed` på annonsen. `scripts/sync_part_photos.py --publish` i Schleich-databasen
  gör godkända reservdelsannonser till nya referensbilder (`part_photo`) och lägger ut ett nytt index; appen
  läser `current.json` vid nästa kallstart.
- Träffsäkerhet i första testet (14 foton av 7 delar): rätt del först i 7 av 10, bland de fem i 8 av 10.
  Fota snett uppifrån på ljust, enfärgat underlag.
- Valfria miljövariabler: `PARTS_BASE` (annan adress till filerna), `PARTS_VERSION` (lås en version).

## 6. GitHub

- Repo `Tayan78/cartoon-hero`, huvudgren `master`.
- **Actions** (`.github/workflows/`):
  - `test.yml` – enhetstester (`npm test`, node:test + falsk D1) och röktest (`scripts/smoke.mjs`, Playwright) på varje PR.
  - `deploy-watcher.yml` – deployar workern + kör D1-migrations när `worker/**` eller `lib/**` ändras på `master`.
  - `verify-secrets.yml` – kontrollerar att hemligheterna finns.
  - `bi-preview.yml` – läsdiagnostik mot D1 (driftstatus).
  - `probe-search.yml` – testsökning mot Tradera.
  - `site.yml` – Finlandssajten: varje natt (03:23 UTC), vid ändring av sajtens kod på `master` eller för hand. `scripts/site-export.mjs` läser dina Schleich-annonser (D1), katalogen, Traderas objektdata (EU-öppen? EU-frakt), dina omdömen och bilderna; `scripts/site-build.mjs` bygger `site/dist/` med `lib/site/`; sedan `wrangler pages deploy`.
- **Secrets** i GitHub: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `APP_TOKEN`, `TRADERA_APP_ID`, `TRADERA_APP_KEY`, `NTFY_TOPIC`, `NTFY_TOKEN`, `TELEGRAM_BOT_TOKEN` (+ chatt-id).

### Finlandssajten (fas 1)

- Sidor på finska (`/fi/`) och svenska (`/sv/`) med egna adresser och hreflang. Finsk sida byggs bara för annonser som är öppna för EU-köpare (Traderas `acceptedBuyerId` 3 eller 4); svenska sidor för alla.
- Inställningar i `site/config.json`: namn, adress, `index` (false = `noindex` och `Disallow` tills du säger till), Vinted-siffrorna (fylls i för hand – Vinted har inget API och skrapas inte).
- Finska namn: `site/fi-names.json`, kopierad från ordlistorna i `schleich-databas` (`data/work/names_fi_*.csv`).
- Sålda annonser ligger kvar som "Myyty"/"Såld" i `sold_days` dagar (noindex, ingen köpknapp).

## 7. Viktiga flöden

**Fota → annons → Tradera**
1. Fota (Figur): bilder laddas upp direkt (Drive eller R2) → `api/listing-process` kör Lens + Gemini + Tradera → status *Klar*.
   Fota (Tillbehör): mallad rubrik/pris → direkt *Klar*, ingen AI.
2. Granska → Godkänn → exportera CSV → importera i ProLister → publiceras på Tradera med appens annons-id som referens.
3. Nattjobbet hämtar dina ordrar och kopplar försäljning till annons och inköp (break-even per parti).

**Marknadsdata (natt kl 03)**
1. Säljarinsamling: bevakade säljares annonser → D1.
2. Schleich-svep: brett sök på Schleich → nya/ändrade annons-id.
3. Detaljer: max 2 500 objekt/natt i steg om 400.
4. Eget konto: ordrar → `own_sales`. Topplista (vecka/månad, Stockholmstid) räknas från detta.

## 8. Var ändrar jag vad?

| Vill ändra | Gör så här |
|---|---|
| App-kod / API | PR till `master` → Vercel deployar |
| Worker / databas | PR som rör `worker/` eller `lib/` → GitHub deployar workern + migrations |
| Apps Script | Klistra in `apps-script/Code.gs` i Googles script-editor och publicera ny version |
| Nycklar | Vercel → Environment Variables; GitHub → Settings → Secrets (för workern) |
| Kostnadstak Cloudflare | `DAILY_WRITE_BUDGET`, `R2_MAX_BYTES`, `R2_DAILY_PUTS` i workern |
