-- Verksamheten: enkel bokföring från 2027. Startlagret (det som fanns kvar 1/1),
-- kostnader utöver inköp (förpackning, utrustning, app och sajt, frakt, annat) och
-- kvittofoton. Kvittona ligger här i databasen och inte i den publika bildlagringen,
-- eftersom de kan innehålla säljarens namn.
CREATE TABLE IF NOT EXISTS book_opening (
  year INTEGER PRIMARY KEY,    -- räkenskapsåret startlagret gäller (1/1)
  value INTEGER NOT NULL,      -- lagrets värde i kr (vad det kostade)
  item_count INTEGER NOT NULL, -- antal figurer i lagret
  note TEXT,
  updated_at TEXT
);
INSERT OR IGNORE INTO book_opening (year, value, item_count, note, updated_at) VALUES
  (2027, 11870, 357, 'Kvar 1/1 2027: 267 annonser på Tradera och 90 på Vinted. Värde: hälften av inköpen 2024 till 2026 (23 740 kr).', '2026-12-16T00:00:00Z');

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  spent_at TEXT NOT NULL,      -- datum (YYYY-MM-DD)
  amount INTEGER NOT NULL,     -- kr inklusive moms
  category TEXT NOT NULL,      -- förpackning / utrustning / app / frakt / annat
  note TEXT,
  receipt_id INTEGER
);
CREATE INDEX IF NOT EXISTS expenses_spent ON expenses (spent_at);

CREATE TABLE IF NOT EXISTS receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  data TEXT NOT NULL           -- JPEG som data-URL (max ca 400 kB)
);

ALTER TABLE purchases ADD COLUMN receipt_id INTEGER;
