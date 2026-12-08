-- Annonser som publicerats direkt via Traderas API (i stället för ProLister-exporten):
-- Tradera-annonsens id och hur den lades ut.
ALTER TABLE ads ADD COLUMN tradera_item_id TEXT;
ALTER TABLE ads ADD COLUMN published_via TEXT;   -- api / prolister
