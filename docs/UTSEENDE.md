# Utseende

Regler för hur appen ska se ut och bete sig. Färgerna och måtten ligger som variabler överst i `public/styles.css`, gemensamma ikoner och felhantering i `public/ui.js`.

## Färg

| Variabel | Används till |
|---|---|
| `--bg` | Sidans botten |
| `--surface` | Kort. Kort har ingen ram |
| `--bar` | Flikrader och menyn |
| `--field`, `--border` | Fält, och ramen på sekundära knappar |
| `--line` | Linjer mellan rader i ett kort |
| `--accent` | Bara huvudknappen, med mörk text (`--on-accent`) |
| `--link` | Länkar |
| `--box` | Lådmärket. Kartongfärgen betyder alltid låda och används inte till annat |
| `--green`, `--yellow`, `--red` | Läge: bra, kolla, fel |

## Delar

- **En huvudknapp per sida** (`.primary`). Övriga val är `.secondary` (ram) eller `.link`.
- **Flikar** (`.chips.seg`): den valda är en vit platta. Samma i Lager, Annonser och övriga vyer.
- **Rad som leder vidare** (`.pa-row` i `.card-list`): fet titel, dämpad rad, eventuell siffra och alltid en pil. Det som inte går att trycka på har ingen pil.
- **Låda** (`.box`): lådans kod på kartongfärg.
- **Egen sida i stället för utfällning.** Överst en länk bakåt med namnet på sidan du kommer till.

## Mått och text

- Textstorlekar: 13, 15, 17, 22, 28 och 34 px. Fält har minst 17 px, annars zoomar telefonen in.
- Hörn: 4, 8, 12, 16 px eller helt runda.
- Allt som går att trycka på är minst 44 px högt.
- Inga emoji. Stjärnan ★ betyder premium.
- Hjälptext är en mening och står bara där den behövs. Skriv figur, låda och parti, inte exemplar, plats och batch.

## Fel

Alla anrop går via `apiFetch`. Utan nät visas "Ingen kontakt. Kolla nätet och försök igen.", och databasfel skrivs om av `felText`. Ett fel får aldrig se ut som att lagret är tomt.
