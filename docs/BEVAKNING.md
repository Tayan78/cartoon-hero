# Bevakning – pling när ett bra Köp nu-parti läggs ut

Körs i Cloudflare (`worker/`), oberoende av appen och telefonen.

## Inköparen

Med `LOT_SCOUT=1` används enbart den nya klassningen i `lib/lotscout.js`. Sökningen tar de 50 senaste i kategori 1000532 med cirka 30 sekunders intervall. Första omgången registrerar befintliga id utan utskick. En avstängd flagga stoppar både nya notiser och kölagring.

- Analys → Inköparen visar möjliga och oklara partier samt tidigare märkningar. Äldre länkar via #lots stöds.
- Nya Schleich-partier med fast pris eller ett aktivt Köp nu-pris upp till `SCOUT_MAX_SEK` (standard 500 kr, exklusive frakt och köparskydd) kan ge en Telegram-notis. Ange taket som en Worker-hemlighet. Noll stänger av annonsnotiserna.
- Notisen är ett tips för manuell granskning. Inget krav på antal, historiska styckpriser eller AI. Rena auktioner ger inga snabbnotiser.
- Id lagras före utskicket. En misslyckad leverans räknas i stats.failed_alerts och försöks inte automatiskt igen. Vid fel på D1 kan en notis komma utan en sparad rad. Kontrollera /status och verifiera kanalen via /test efter aktivering.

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

## Deploy
GitHub Actions (`.github/workflows/deploy-watcher.yml`) deployar när `worker/` eller `lib/` ändras på master. Hemligheter i GitHub: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `TRADERA_APP_ID`, `TRADERA_APP_KEY`, `APP_TOKEN`, `NTFY_TOPIC` och valfritt `TELEGRAM_BOT_TOKEN` och `NTFY_TOKEN` (access token från ett gratis konto på ntfy.sh – då gäller ntfy:s gränser per konto i stället för per IP, vilket behövs eftersom Cloudflares IP-adresser delas med många). Misslyckas en notis visar `/test` och `/status` (`ntfy_error`) ntfy:s svar. Kontrollera dem med Actions → *Kontrollera hemligheter*.
