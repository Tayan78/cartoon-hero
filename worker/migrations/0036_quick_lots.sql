-- Snabbvärdera (docs/SNABBVARDERA.md): dina manuella värderingar, helt skilda från annonserna som
-- hittas automatiskt. Nya tabeller, inget annat ändras.
-- Återställning: worker/rollback/0036_quick_lots.down.sql.
CREATE TABLE IF NOT EXISTS quick_lots (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  saved INTEGER NOT NULL DEFAULT 0,  -- 0 = utkast, raderas efter ett dygn
  title TEXT,
  mode TEXT NOT NULL,                -- samma | olika
  input TEXT NOT NULL,               -- JSON: dina uppgifter när bilderna skickades
  agent TEXT,                        -- JSON: systemets bedömning med kalkyl och schabloner. Skrivs en gång.
  mine TEXT,                         -- JSON: dina antal, uppgifter och kalkyl när du sparade
  profit_ore INTEGER,                -- vinsten i mine, för listan
  purchase_id INTEGER                -- inköpet som registrerats från värderingen
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS quick_lots_saved ON quick_lots (saved, created_at);

-- Bilderna sparas bara om du väljer det. En rad per bild, nerskalad.
CREATE TABLE IF NOT EXISTS quick_photos (
  lot_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (lot_id, idx)
);
