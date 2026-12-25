-- Dina rättelser av antalen (docs/BILDANALYS.md). En logg: rader läggs till men ändras aldrig.
-- Den senaste raden per annons gäller. counts = NULL betyder att rättelsen är ångrad.
-- Återställning: worker/rollback/0035_lot_corrections.down.sql.
CREATE TABLE IF NOT EXISTS analysis_corrections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  counts TEXT,                      -- JSON: hästar, föl, ryttare och övriga människor enligt dig
  profit_ore INTEGER,               -- vinsten med dina antal, till priset som gällde då
  agent TEXT NOT NULL               -- JSON: antal, källa, säkerhet, vinst och version enligt systemet
);
CREATE INDEX IF NOT EXISTS analysis_corrections_ad ON analysis_corrections (source, external_id, id);

-- Vid driftsättningen av 0034 sparades några ursprungsvärderingar innan bilden var läst.
-- De tas bort och sparas en gång till, med bilden. Bara rader utan bild, där bilden lästes efteråt.
DELETE FROM analysis_forecasts
 WHERE json_extract(data, '$.image') IS NULL
   AND EXISTS (SELECT 1 FROM image_jobs i WHERE i.source = analysis_forecasts.source AND i.external_id = analysis_forecasts.external_id AND i.updated_at >= analysis_forecasts.created_at);
