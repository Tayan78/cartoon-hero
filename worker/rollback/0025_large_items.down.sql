-- Rollback för 0025 (körs bara för hand). Stall och fordon blir vanliga exemplar
-- (grp stall/fordon finns kvar); genomgång, saknade delar och fördelningsregel försvinner.
-- Monteringsuttagen ligger kvar som vanliga uttag ur reservdelssaldot.
DROP INDEX IF EXISTS inv_qty_item;
ALTER TABLE inv_qty_moves DROP COLUMN item_id;
ALTER TABLE inventory_items DROP COLUMN alloc_rule;
ALTER TABLE inventory_items DROP COLUMN calc_status;
ALTER TABLE inventory_items DROP COLUMN note;
ALTER TABLE inventory_items DROP COLUMN missing;
ALTER TABLE inventory_items DROP COLUMN completeness;
ALTER TABLE inventory_items DROP COLUMN check_status;
