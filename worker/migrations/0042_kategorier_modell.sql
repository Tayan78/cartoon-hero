-- Kategori och modell på lagerexemplar (docs/LAGER.md, "Kategorier och ryttare").
-- Bara tillägg: befintliga exemplar har NULL och klassas aldrig om automatiskt.
-- Gruppen (premium/standard/tillbehor/stall/fordon) är oförändrad och styr som förut
-- klass, kostnadsfördelning, fotoordning och prissteg.
ALTER TABLE inventory_items ADD COLUMN category TEXT;     -- hast, fol, bayala_hast, bayala_fol, ryttare, manniska, djur, tillbehor, stall, fordon
ALTER TABLE inventory_items ADD COLUMN person_id TEXT;    -- R0001 … i registret (databasen schleich). Ingen främmande nyckel: olika databaser
ALTER TABLE inventory_items ADD COLUMN person_name TEXT;  -- namnet vid registreringen, för visning
CREATE INDEX IF NOT EXISTS inventory_items_person ON inventory_items (person_id) WHERE person_id IS NOT NULL;
