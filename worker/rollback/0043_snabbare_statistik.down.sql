-- Rollback för 0043 (körs bara för hand). Inga annonser eller uppgifter försvinner, bara
-- index och färdigräknade siffror. Koden räknar då om siffrorna varje gång, som förut.
CREATE INDEX IF NOT EXISTS listings_seller ON listings (seller_id);
DROP INDEX IF EXISTS listings_seller_status;
DROP INDEX IF EXISTS listings_first_seen;
DROP INDEX IF EXISTS listings_status_end;
DROP TABLE IF EXISTS stats_cache;
