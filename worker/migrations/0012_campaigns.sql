-- Priskampanjer på dina Tradera-annonser: vilka annonser som sänktes, från vad
-- till vad, och om det gick. Används för loggen och för Ångra.
CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  label TEXT,                   -- t.ex. "−10 % · legat ute ≥ 30 dagar"
  percent REAL,
  min_price INTEGER,
  rounding TEXT,                -- krona / nio
  undone_at TEXT                -- när kampanjen ångrades
);

CREATE TABLE IF NOT EXISTS campaign_items (
  campaign_id INTEGER NOT NULL,
  item_id TEXT NOT NULL,        -- Tradera-annonsens id
  title TEXT,
  item_type INTEGER,            -- 1 auktion, 3 Köp nu, 4 butik
  old_price INTEGER,            -- Köp nu-pris (butik: priset) före
  new_price INTEGER,
  old_opening INTEGER,          -- utropspris före (auktion)
  new_opening INTEGER,
  status TEXT,                  -- sänkt / köad / fel / hoppad / återställd
  error TEXT,
  request_id INTEGER,           -- butiksannonser: Traderas kö-id
  updated_at TEXT,
  PRIMARY KEY (campaign_id, item_id)
);
CREATE INDEX IF NOT EXISTS campaign_items_item ON campaign_items (item_id);
