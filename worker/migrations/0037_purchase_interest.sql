-- Din köpbedömning per annons och gränserna för notiser i provläge (docs/KOPNOTISER.md).
-- En ny tabell och en ny kolumn: annonser, rättelser och värderingar är orörda.
-- Återställning: worker/rollback/0037_purchase_interest.down.sql.

-- En logg: rader läggs till men ändras aldrig. Den senaste raden per annons gäller.
CREATE TABLE IF NOT EXISTS analysis_interest (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  interest TEXT,                    -- ja | nej | kanske. NULL = bedömningen är ångrad.
  agent TEXT NOT NULL               -- JSON: systemets status, kalkyl och säkerhet vid samma tillfälle
);
CREATE INDEX IF NOT EXISTS analysis_interest_ad ON analysis_interest (source, external_id, id);

-- Reglerna för notiser i provläge (JSON). NULL = startvärdena i lib/notifyrules.js.
ALTER TABLE analysis_settings ADD COLUMN rules TEXT;
