-- Rollback för 0042 (körs bara för hand). Kategorier och modellkopplingar på exemplaren
-- försvinner. Exemplar, grupper, kostnader och platser rörs inte.
DROP INDEX IF EXISTS inventory_items_person;
ALTER TABLE inventory_items DROP COLUMN person_name;
ALTER TABLE inventory_items DROP COLUMN person_id;
ALTER TABLE inventory_items DROP COLUMN category;
