# Notiser från Tradera

Reglerna finns i `worker/src/notices.js` och använder samma gallring som Partier ([GALLRING.md](GALLRING.md)). De läser bara det
som sökningen redan har gett: inga extra anrop, ingen AI och inga skrivningar till databasen. Läget sparas i bevakningens egen lagring.

**Provläge är standard.** Inget skickas. Drift visar vad som skulle ha skickats, vad som stoppades och varför. Rubriker sparas inte.

En ny annons prövas om den har Köp nu för högst 500 kr (`SCOUT_MAX_SEK`) och klarar grundkraven i `scoutAlert`. Sedan:

| Utfall | Vad händer? |
| --- | --- |
| A eller B | Egen notis direkt |
| C | Samlas till högst en notis per dygn, efter kl. 18 svensk tid |
| Bortsorterad, eller en rubrik med bara sökord | Ingen notis |
| Tredje annonsen i A eller B från samma säljare samma dygn | En samlad notis när säljaren har varit tyst i tio minuter |
| Fler än fem notiser på en timme | Annonsen läggs i dygnsnotisen |

Taket per timme gäller alla notiser tillsammans. Saknas säljarens nummer gäller bara timtaket.

**Bara sökord** är minst fyra led mellan kommatecken, mest ett eller två ord per led och inget antal. Ordet "hästar" räknas då inte
som tecken på ett parti. Annonsen finns kvar i Inköparen, högst i C. Märkningen görs när annonsen hittas och gäller därför bara nya.

## Slå på och stänga av

Två hemligheter i workern `loppis-bevakning`. Båda krävs för att något ska skickas:

- `NOTICE_MODE` = `live`. Allt annat är provläge.
- `SCOUT_MAX_SEK` över 0. Noll stoppar alla annonsnotiser direkt, även för Vinted och Blocket.

Testnotisen (`/test`) fungerar alltid. Vinted och Blocket har egna regler och egna brytare i Drift ([EXTERNA-KALLOR.md](EXTERNA-KALLOR.md)).
