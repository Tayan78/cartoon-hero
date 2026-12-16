-- Verksamheten: försäljning utanför Tradera (Vinted, Blocket, Marketplace, loppis …).
-- Tradera-försäljningen finns redan i own_sales (hämtas automatiskt). Köparens namn
-- sparas aldrig, bara datum, rubrik och pris. private = 1: inte verksamheten (t.ex.
-- sådant som inte är leksaker); räknas inte i siffrorna men syns i listan.
CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  sold_at TEXT NOT NULL,        -- YYYY-MM-DD
  platform TEXT NOT NULL,       -- vinted / blocket / marketplace / loppis / annat
  title TEXT,
  price INTEGER NOT NULL,       -- vad köparen betalade för varan (utan frakt)
  fee INTEGER NOT NULL DEFAULT 0, -- avgift du betalade till plattformen
  item_count INTEGER NOT NULL DEFAULT 1,
  private INTEGER NOT NULL DEFAULT 0,
  ref TEXT UNIQUE,              -- för import: samma försäljning läggs aldrig in två gånger
  note TEXT
);
CREATE INDEX IF NOT EXISTS sales_sold ON sales (sold_at);

ALTER TABLE own_sales ADD COLUMN private INTEGER NOT NULL DEFAULT 0;
