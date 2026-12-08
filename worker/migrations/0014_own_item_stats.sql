-- Visningar och bevakningar (minneslista) per egen Tradera-annons och dag, från
-- GET /v4/listings/seller-items/statistics. API:et visar bara läget nu – historiken
-- (visningar per dag, effekt av prissänkningar) sparas här. En rad per annons och dag.
CREATE TABLE IF NOT EXISTS own_item_stats (
  item_id TEXT NOT NULL,
  day TEXT NOT NULL,            -- ÅÅÅÅ-MM-DD, svensk tid
  views INTEGER,
  wishlist INTEGER,
  price INTEGER,
  updated_at TEXT,
  PRIMARY KEY (item_id, day)
);
CREATE INDEX IF NOT EXISTS own_item_stats_day ON own_item_stats (day);
