-- Sparade ProLister-exporter (CSV), så att en fil alltid kan laddas ner igen.
-- De 30 senaste behålls; äldre tas bort när en ny sparas.
CREATE TABLE IF NOT EXISTS exports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT,                    -- prolister-ÅÅÅÅMMDD-TTMM.csv
  created_at TEXT,
  count INTEGER,                -- antal annonser i filen
  ids TEXT,                     -- JSON-lista med annons-id
  csv TEXT
);
