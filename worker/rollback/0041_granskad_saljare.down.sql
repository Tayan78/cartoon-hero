-- Tar bort Granskad och säljarens id. Lägg tillbaka den äldre koden först. Annonser och märkningar ligger kvar.
UPDATE scout_external SET data = json_remove(data, '$.seller_id') WHERE json_extract(data, '$.seller_id') IS NOT NULL;
ALTER TABLE scout_hits DROP COLUMN seller_id;
ALTER TABLE scout_hits DROP COLUMN reviewed_buy;
ALTER TABLE scout_hits DROP COLUMN reviewed_price;
ALTER TABLE scout_hits DROP COLUMN reviewed_at;
ALTER TABLE scout_external DROP COLUMN reviewed_ore;
ALTER TABLE scout_external DROP COLUMN reviewed_at;
DELETE FROM d1_migrations WHERE name = '0041_granskad_saljare.sql';
