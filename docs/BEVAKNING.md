# Bevakning – pling när ett bra Köp nu-parti läggs ut

Körs i Cloudflare (`worker/`), oberoende av appen och telefonen.

## Så fungerar det
1. Var 30:e sekund söks de 50 nyaste annonserna i kategorin *Miniatyrer & leksaksfigurer* (1000532). Traderas gräns är 10 000 anrop per dygn och metod – bevakningen använder 2 880, resten går till Fynd och marknadsinsamlingen.
2. Nya annonser som är **partier i en bevakad nisch** (i dag Schleich-djur), har **antal i rubriken** och går att **köpa direkt** (Köp nu, eller auktion med Köp nu-pris) blir kandidater.
3. Kandidaten hämtas för frakten och värderas med samma kod som Fynd: antal × netto per figur från styckförsäljningen i fliken Marknad, köparskydd (2 kr + 5 %) och frakt, och plingar från **1,5×** värdet (`WATCH_MULTIPLE` i `worker/src/watch.js`; Fynd och appen räknar grönt från 2×).
4. **Minst 1,5× → notis via Telegram** (ntfy som reserv) med bild, totalpris, värde och en knapp som öppnar annonsen.

Första körningen räknar allt som redan ligger ute som sett, så det kommer ingen notisflod. Marknadspriserna hämtas från appen (`/api/marketdata`, `singles`) en gång i timmen. Avgiften är standardregelns 10 %, inte den som är ändrad i telefonen.

Partiförsöket (avstängt som standard, `LOT_SCOUT = "1"`) jämför dagens urval med en bredare textklassning på samma söksvar, utan extra anrop eller notiser. Se [PARTIFORSOK.md](PARTIFORSOK.md).

## Styra bevakningen
Adress: `https://loppis-bevakning.<din-subdomän>.workers.dev` – lägg till `?token=<APP_TOKEN>`:
- `/status` – går den, senaste sökning, antal sedda, kandidater, notiser, senaste fel
- `/test` – skickar en testnotis
- `/test?annons=1` – skickar en påhittad träff (grönt Köp nu-parti) så du ser hur en riktig notis ser ut
- `/telegram` – kopplar din Telegram (se nedan)
- `/pause`, `/resume`

## Telegram
ntfy på iPhone plingar ofta först när appen öppnas, så notiserna går via en egen Telegram-bot:
1. Skriv `/newbot` till **@BotFather** i Telegram, välj ett namn och ett användarnamn. Du får en token.
2. Lägg in den som `TELEGRAM_BOT_TOKEN` i GitHub (Settings → Secrets and variables → Actions) och kör Actions → *Deploya bevakningen*.
3. Öppna din bot i Telegram och tryck **Starta**.
4. Öppna `/telegram?token=…` – bevakningen kopplar sig till chatten och skickar en bekräftelse.

Går Telegram inte att nå skickas notisen via ntfy i stället. `/status` visar `telegram` (bot, kopplad, senaste fel).

## Databasen
Samma worker har marknadsdatabasen (D1) under `/data/...` – se `docs/DATABAS.md`.

## Fler nischer
Lägg till nischen i `lib/niches.js` och dess id i `WATCH_NICHES` i `worker/src/watch.js`. Värderingen kräver styckförsäljning i fliken Marknad för nischen (bevaka säljare i nischen först).

## Deploy
GitHub Actions (`.github/workflows/deploy-watcher.yml`) deployar när `worker/` eller `lib/` ändras på master. Hemligheter i GitHub: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `TRADERA_APP_ID`, `TRADERA_APP_KEY`, `APP_TOKEN`, `NTFY_TOPIC` och valfritt `TELEGRAM_BOT_TOKEN` och `NTFY_TOKEN` (access token från ett gratis konto på ntfy.sh – då gäller ntfy:s gränser per konto i stället för per IP, vilket behövs eftersom Cloudflares IP-adresser delas med många). Misslyckas en notis visar `/test` och `/status` (`ntfy_error`) ntfy:s svar. Kontrollera dem med Actions → *Kontrollera hemligheter*.
