# Loppisskannern

Privat PWA för reselling av Schleich: fota, värdera, annonsera och bevaka partier. Ren JavaScript (ES-moduler) utan ramverk och utan byggsteg. Svara, kommentera kod, skriv dokumentation och commit-meddelanden på svenska.

## Kommandon

```bash
npm ci                                  # krävs först, annars faller många tester på saknade paket
npm test                                # alla enhetstester (node:test)
node --test test/inventory.test.js      # en testfil (byt namn)
npm run dev:mock                        # appen utan nycklar, lösenord "test", http://localhost:3000
node scripts/smoke.mjs                  # röktest i Chromium, ca 3 min, kräver paketet playwright
```

## Delarna och vart de deployas

Merge till `master` är produktion.

| Del | Kod | Deploy |
|---|---|---|
| Appen och API:t | `public/`, `api/`, `lib/` | Vercel |
| Bevakningen `loppis-bevakning` | `worker/`, `lib/`, `collector/` | `deploy-watcher.yml`, som även kör D1-migrationerna |
| Bildanalysen `loppis-bildanalys` | `worker-bild/` och delar av `lib/` och `worker/src/` | `deploy-bild.yml` |
| Finlandssajten | `site/`, `lib/site/`, `scripts/site-*.mjs` | `site.yml`, även varje natt |
| Google Apps Script | `apps-script/Code.gs` | Klistras in för hand |

## Regler

- **Ändrat i `public/`:** höj `VERSION` i `public/sw.js`. Nya filer som appen laddar läggs också till i `SHELL`.
- **Ny import i en worker:** filen måste finnas under `paths` i tjänstens deploy-workflow. `test/deploy-paths.test.js` säger vilken som saknas.
- **Databasen:** ändra aldrig en migration som finns på `master`, den körs inte igen. Skapa nästa nummer i `worker/migrations/` (databasen `loppis`) eller `worker/migrations-catalog/` (`schleich`), med en `.down.sql` i `worker/rollback/` (prefix `catalog-` för katalogen).
- **Katalogen:** tabellerna `item`, `set`, `part` och `sale` i `schleich` underhålls av ägaren. Appen läser dem bara.
- **Hemligheter:** bara namnen får stå i repot, aldrig värdena. R2-bucketen `schleich-referens` är privat och ska inte göras publik.
- **Kostnadsspärrar och provlägen:** höj inga tak och slå inte på skarpa notiser (`NOTICE_MODE`) utan uttryckligt ja.
- **Beteende som ändras:** uppdatera testet och rätt dokument i samma PR. Ändras ett synligt flöde, uppdatera även `scripts/smoke.mjs`.

Hooks i `.claude/hooks/vakt.mjs` bevakar reglerna om `VERSION` och gamla migrationer: de stoppar ändringen eller påminner innan Claude avslutar.

## Dokument (läs det som rör uppgiften)

- `docs/SYSTEM.md`: helheten, tjänster, miljövariabler och flöden. Börja här.
- `docs/AFFAR.md`: affären bakom appen. `docs/BACKLOG.md`: det som inte är byggt.
- `docs/DATABAS.md`, `docs/PRODUKTREGISTER.md`: D1 och produktregistret.
- `docs/LAGER.md`, `docs/PRISSTEGE.md`, `docs/VINTED.md`: lager, prissänkningar och Vinted.
- `docs/GALLRING.md`, `docs/ANALYSKO.md`, `docs/BILDANALYS.md`, `docs/EXTERNA-KALLOR.md`, `docs/PARTIFORSOK.md`: Inköparen.
- `docs/BEVAKNING.md`, `docs/NOTISER.md`, `docs/KOPNOTISER.md`: bevakning och notiser.
- `docs/UTSEENDE.md`: färger, knappar, flikar och texter. Läs före ändringar i `public/`.
- `docs/SNABBVARDERA.md`, `docs/HEM.md`, `docs/ALPHA-v1.md`: Snabbvärdera, Hem och första versionens flöden.
