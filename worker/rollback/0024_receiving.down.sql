-- Rollback för 0024 (körs bara för hand). Tar bort mottagningsgrupperna; exemplar,
-- inköp och annonser finns kvar. Reservdelssaldon, påsar och utkast försvinner.
DROP TABLE IF EXISTS inv_receipt_drafts;
DROP TABLE IF EXISTS inv_qty_moves;
DROP TABLE IF EXISTS inv_bags;
ALTER TABLE batch_receipts DROP COLUMN image;
ALTER TABLE batch_receipts DROP COLUMN summary;
ALTER TABLE purchases DROP COLUMN loss_decided_at;
ALTER TABLE purchases DROP COLUMN cost_method;
ALTER TABLE purchases DROP COLUMN parts_cost_ore;
ALTER TABLE purchases DROP COLUMN delivered_at;
ALTER TABLE inventory_items DROP COLUMN class;
ALTER TABLE inventory_items DROP COLUMN grp;
