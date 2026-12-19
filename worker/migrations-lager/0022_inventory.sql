-- Lagerhantering (etapp 1): unika exemplar från inköp till skickad order.
-- Ligger utanför worker/migrations tills den godkänts för produktion, så att
-- deployflödet inte kör den av misstag. Återställning: 0022_inventory.down.sql.
-- Bara nya tabeller och nya kolumner – inga befintliga data ändras.
--
-- Belopp i lagret räknas i heltalsören (*_ore). Tider i UTC (ISO 8601).

-- Partiet = befintligt inköp (purchases). Nytt: läsbart parti-ID och stängt.
ALTER TABLE purchases ADD COLUMN batch_code TEXT;      -- P-2026-042
ALTER TABLE purchases ADD COLUMN closed_at TEXT;       -- partiet stängt = kostnaden slutlig
CREATE UNIQUE INDEX IF NOT EXISTS purchases_batch_code ON purchases (batch_code) WHERE batch_code IS NOT NULL;

CREATE TABLE IF NOT EXISTS locations (
  code TEXT PRIMARY KEY,                -- IN01, A04
  name TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  counted_at TEXT                       -- senast inventerad
);

-- En mottagning. id skapas av appen, så att en upprepad begäran ger samma resultat.
CREATE TABLE IF NOT EXISTS batch_receipts (
  id TEXT PRIMARY KEY,
  purchase_id INTEGER NOT NULL,
  received_at TEXT NOT NULL,
  count INTEGER NOT NULL,
  location TEXT,
  note TEXT
);

-- Ett fysiskt exemplar. status = fysiskt läge, inte arbetssteg eller kanal.
CREATE TABLE IF NOT EXISTS inventory_items (
  id TEXT PRIMARY KEY,                  -- S00124
  seq INTEGER NOT NULL UNIQUE,
  purchase_id INTEGER NOT NULL,
  receipt_id TEXT,
  model_number TEXT,                    -- kopplingen till modellen, oberoende av annonsrubriken
  title TEXT,
  condition TEXT,
  label TEXT,                           -- läsbar etikett för likadana exemplar
  location TEXT,
  status TEXT NOT NULL DEFAULT 'i_lager', -- i_lager / saknas / skickad / retur / borta
  image TEXT,
  cost_ore INTEGER,                     -- null = okänd
  cost_source TEXT NOT NULL DEFAULT 'okänd', -- fördelad / preliminär / okänd
  received_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS inventory_items_purchase ON inventory_items (purchase_id);
CREATE INDEX IF NOT EXISTS inventory_items_location ON inventory_items (location);
CREATE INDEX IF NOT EXISTS inventory_items_model ON inventory_items (model_number);

-- Historik: varje ändring med tidigare och nytt värde, orsak och källa.
CREATE TABLE IF NOT EXISTS inventory_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  item_id TEXT,
  purchase_id INTEGER,
  kind TEXT NOT NULL,                   -- mottagen / flytt / kostnad / status / reserverad / frigjord / skickad / retur / inventering / ändrad
  old_value TEXT,
  new_value TEXT,
  reason TEXT,
  source TEXT,                          -- app / import / order:<id>
  ref TEXT
);
CREATE INDEX IF NOT EXISTS inventory_events_item ON inventory_events (item_id, at);

-- Kanalannons (Tradera/Vinted) och vilka exemplar den innehåller.
CREATE TABLE IF NOT EXISTS inv_listings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL,                -- tradera / vinted / annat
  account TEXT NOT NULL DEFAULT '',
  external_id TEXT NOT NULL,            -- annons-id eller intern referens
  title TEXT,
  price_ore INTEGER,
  url TEXT,
  status TEXT NOT NULL DEFAULT 'aktiv', -- aktiv / spärrad (lokalt) / avpublicerad (bekräftat) / såld / avslutad
  first_published_at TEXT,
  checked_at TEXT,                      -- senast kontrollerad mot kanalen
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (channel, account, external_id)
);
CREATE TABLE IF NOT EXISTS inv_listing_items (
  listing_id INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (listing_id, item_id)
);
CREATE INDEX IF NOT EXISTS inv_listing_items_item ON inv_listing_items (item_id);

-- Order, orderrader (en per såld annons) och exemplaren i varje rad. Inga köparuppgifter.
CREATE TABLE IF NOT EXISTS inv_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL,
  account TEXT NOT NULL DEFAULT '',
  external_order_id TEXT,               -- kanalens ordernummer när det finns
  source_ref TEXT,                      -- källreferens när ordernummer saknas (import)
  sold_at TEXT,
  total_ore INTEGER,                    -- null = okänt belopp
  fees_ore INTEGER NOT NULL DEFAULT 0,
  shipping_ore INTEGER NOT NULL DEFAULT 0, -- din fraktkostnad
  item_count INTEGER,                   -- antal enligt kanalen (orderinformation)
  status TEXT NOT NULL,                 -- reserverad / packad / skickad / avbruten / historik
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS inv_orders_ext ON inv_orders (channel, account, external_order_id) WHERE external_order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS inv_orders_ref ON inv_orders (source_ref) WHERE source_ref IS NOT NULL;
CREATE TABLE IF NOT EXISTS inv_order_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  listing_id INTEGER,
  title TEXT,
  price_ore INTEGER                     -- radens pris, räknas en gång även för paket
);
CREATE INDEX IF NOT EXISTS inv_order_lines_order ON inv_order_lines (order_id);
CREATE TABLE IF NOT EXISTS inv_order_line_items (
  line_id INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  picked INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (line_id, item_id)
);
CREATE INDEX IF NOT EXISTS inv_order_line_items_item ON inv_order_line_items (item_id);

-- Reservation: databasen garanterar högst en levande per exemplar.
CREATE TABLE IF NOT EXISTS inv_reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL,
  order_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  released_at TEXT,
  reason TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS inv_reservations_live ON inv_reservations (item_id) WHERE released_at IS NULL;

-- Återbetalningar och andra betalningar per order.
CREATE TABLE IF NOT EXISTS inv_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  kind TEXT NOT NULL,                   -- återbetalning
  amount_ore INTEGER NOT NULL,
  at TEXT NOT NULL,
  ref TEXT,                             -- samma ref två gånger = samma återbetalning
  note TEXT,
  UNIQUE (order_id, ref)
);

-- Öppna uppgifter, t.ex. avpublicera en annan annons med ett reserverat exemplar.
CREATE TABLE IF NOT EXISTS inv_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                   -- avpublicera / utred
  listing_id INTEGER,
  order_id INTEGER,
  item_id TEXT,
  status TEXT NOT NULL DEFAULT 'öppen', -- öppen / klar
  created_at TEXT NOT NULL,
  done_at TEXT,
  UNIQUE (kind, listing_id, order_id)
);

-- Importer: körningen och allt den skapade (för återställning).
CREATE TABLE IF NOT EXISTS import_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  file_name TEXT,
  file_hash TEXT,
  summary TEXT,                         -- JSON
  undone_at TEXT
);
CREATE TABLE IF NOT EXISTS import_created (
  run_id INTEGER NOT NULL,
  entity TEXT NOT NULL,                 -- listing / order
  entity_id INTEGER NOT NULL,
  PRIMARY KEY (run_id, entity, entity_id)
);
CREATE TABLE IF NOT EXISTS import_review (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  sheet TEXT,
  row_ref TEXT,
  reason TEXT,
  data TEXT,                            -- JSON (inga köparuppgifter)
  status TEXT NOT NULL DEFAULT 'öppen'
);
