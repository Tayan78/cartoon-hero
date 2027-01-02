-- Snabbare frågor mot listings (ca 57 000 annonser). D1 tar en fråga i taget, så en
-- fråga som läser hela tabellen får allt annat att vänta.

-- Avslutade och sålda under en period: marknaden, ligan och annonser som saknar besked.
CREATE INDEX IF NOT EXISTS listings_status_end ON listings (status, end_at);
-- Nya annonser per dag i Drift.
CREATE INDEX IF NOT EXISTS listings_first_seen ON listings (first_seen);
-- En säljares annonser per status. Ersätter listings_seller, som bara hade seller_id.
CREATE INDEX IF NOT EXISTS listings_seller_status ON listings (seller_id, status);
DROP INDEX IF EXISTS listings_seller;

-- Färdigräknade siffror för Drift och Marknaden, så att de inte räknas om vid varje visning.
CREATE TABLE IF NOT EXISTS stats_cache (
  key TEXT PRIMARY KEY,     -- drift / marknad:30 / produkter:15
  value TEXT NOT NULL,      -- JSON
  counted_at TEXT NOT NULL
);
