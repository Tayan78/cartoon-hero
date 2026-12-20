-- Mottagning i grupper (premium / standard / tillbehör / reservdelar / utred / kassation).
-- Bara tillägg: befintliga exemplar, inköp, annonser och försäljning ändras inte.
-- Äldre inköp har cost_method NULL och fördelas som förut (jämnt på alla exemplar).

-- Exemplarets grupp och ekonomiska klass. NULL = äldre exemplar (räknas som A).
ALTER TABLE inventory_items ADD COLUMN grp TEXT;     -- premium / standard / tillbehor
ALTER TABLE inventory_items ADD COLUMN class TEXT;   -- A / B

ALTER TABLE purchases ADD COLUMN delivered_at TEXT;     -- Allt levererat (kan vara klart medan Utred återstår)
ALTER TABLE purchases ADD COLUMN parts_cost_ore INTEGER; -- belopp avsatt för reservdelar (C) före fördelningen
ALTER TABLE purchases ADD COLUMN cost_method TEXT;       -- NULL = äldre; 'ab' = lika på A och B, C och D noll
ALTER TABLE purchases ADD COLUMN loss_decided_at TEXT;   -- uttryckligt beslut: kostnaden är förlust (bara kassation)

ALTER TABLE batch_receipts ADD COLUMN summary TEXT;      -- JSON: vad som togs emot per grupp
ALTER TABLE batch_receipts ADD COLUMN image TEXT;        -- frivilligt översiktsfoto (inte en annonsbild)

-- Oräknade påsar: en behållare med okänt innehåll, aldrig en såld figur.
CREATE TABLE IF NOT EXISTS inv_bags (
  id TEXT PRIMARY KEY,                 -- P042-1
  purchase_id INTEGER NOT NULL,
  receipt_id TEXT,
  location TEXT,
  image TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'oräknad', -- oräknad / tom / såld
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS inv_bags_purchase ON inv_bags (purchase_id);

-- Antal i stället för individer: reservdelar (del), väntande beslut (utred) och kassation.
-- Saldot är summan av rörelserna; ref gör varje åtgärd idempotent.
CREATE TABLE IF NOT EXISTS inv_qty_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT NOT NULL UNIQUE,
  at TEXT NOT NULL,
  purchase_id INTEGER NOT NULL,
  kind TEXT NOT NULL,                  -- del / utred / kassation
  article TEXT,                        -- normaliserad nyckel, t.ex. "rött äpple"
  article_name TEXT,
  part_ref TEXT,                       -- artikelnummer i reservdelskatalogen om känt
  condition TEXT,
  location TEXT,
  qty INTEGER NOT NULL,                -- + in, − ut
  bag_id TEXT,
  receipt_id TEXT,
  source TEXT NOT NULL,                -- mottagning / sortering / beslut / uttag
  reason TEXT
);
CREATE INDEX IF NOT EXISTS inv_qty_article ON inv_qty_moves (kind, article, location);
CREATE INDEX IF NOT EXISTS inv_qty_purchase ON inv_qty_moves (purchase_id, kind);

-- Utkast för en pågående mottagning (påverkar varken saldo eller resultat).
CREATE TABLE IF NOT EXISTS inv_receipt_drafts (
  receipt_id TEXT PRIMARY KEY,
  purchase_id INTEGER NOT NULL,
  data TEXT NOT NULL,
  version INTEGER NOT NULL,
  device TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS inv_receipt_drafts_purchase ON inv_receipt_drafts (purchase_id);
