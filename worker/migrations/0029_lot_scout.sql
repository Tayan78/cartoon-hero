-- Försök: vilka Schleich-partier missar bevakningen? (docs/PARTIFORSOK.md)
-- Bara en ny tabell. Inga befintliga data ändras. Skrivs bara när funktionsflaggan
-- LOT_SCOUT = "1" är satt i workern (av som standard). Återställning:
-- worker/rollback/0029_lot_scout.down.sql.
--
-- En rad per Tradera-annons som bevakningens sökning returnerat. Ingen rubrik, text
-- eller bild sparas – bara annons-id, annonsform, pris/bud och urvalens orsakskoder.
CREATE TABLE IF NOT EXISTS scout_hits (
  id INTEGER PRIMARY KEY,          -- Traderas annons-id (länk: https://www.tradera.com/item/<id>)
  first_seen TEXT NOT NULL,        -- första gången sökningen returnerade annonsen
  changed_at TEXT NOT NULL,        -- senaste ändring av pris, bud eller klassning
  end_at TEXT,
  format TEXT,                     -- auktion | auktion_kop_nu | fast_pris | okand
  price_kind TEXT,                 -- fast | bud (ledande, inte slutpris) | utrop
  price INTEGER,
  buy_now INTEGER,
  bids INTEGER,
  a_hit INTEGER NOT NULL DEFAULT 0, -- dagens urval (före värdering)
  a_reason TEXT,
  b_group TEXT,                    -- parti | oklart | enstaka | tillbehor | irrelevant
  b_reasons TEXT,                  -- kommaseparerade orsakskoder
  horses INTEGER, riders INTEGER, accessories INTEGER, figures INTEGER, parts INTEGER, unspecified INTEGER,
  ambiguous INTEGER NOT NULL DEFAULT 0,
  model_numbers TEXT,
  control INTEGER NOT NULL DEFAULT 0, -- slumpmässigt kontrollurval
  label TEXT,                      -- din bedömning: rakna | ointressant | oklar
  labeled_at TEXT,
  version INTEGER                  -- klassningens version (lib/lotscout.js SCOUT_VERSION)
);
CREATE INDEX IF NOT EXISTS scout_hits_first ON scout_hits (first_seen);
CREATE INDEX IF NOT EXISTS scout_hits_group ON scout_hits (b_group, a_hit);
