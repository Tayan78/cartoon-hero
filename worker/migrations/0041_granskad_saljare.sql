-- Granskad som egen status, och säljarens id för att kunna gruppera annonser (docs/GALLRING.md).
-- Märkningen (label) påverkas inte. Återställning: worker/rollback/0041_granskad_saljare.down.sql.
-- Priset när du granskade sparas, så att annonsen kan visas igen när priset sänks.
ALTER TABLE scout_external ADD COLUMN reviewed_at TEXT;
ALTER TABLE scout_external ADD COLUMN reviewed_ore INTEGER;
ALTER TABLE scout_hits ADD COLUMN reviewed_at TEXT;
ALTER TABLE scout_hits ADD COLUMN reviewed_price INTEGER; -- samma som price
ALTER TABLE scout_hits ADD COLUMN reviewed_buy INTEGER; -- samma som buy_now
-- Bara id, aldrig namn. På Vinted ligger det i data (seller_id). Rensas med rubriken efter 90 dagar.
ALTER TABLE scout_hits ADD COLUMN seller_id TEXT;
UPDATE scout_hits SET seller_id = (SELECT l.seller_id FROM listings l WHERE l.id = CAST(scout_hits.id AS TEXT))
  WHERE CAST(id AS TEXT) IN (SELECT id FROM listings WHERE seller_id IS NOT NULL);
