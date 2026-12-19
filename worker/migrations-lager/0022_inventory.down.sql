-- Återställning av 0022_inventory.sql. Tar bort lagrets tabeller och index.
-- Befintliga inköp, annonser och försäljning rörs inte. Kolumnerna batch_code
-- och closed_at på purchases tas bort sist (kräver SQLite 3.35+, som D1 har).
-- Kör: npx wrangler d1 execute loppis --remote --file worker/migrations-lager/0022_inventory.down.sql
-- och ta sedan bort raden för 0022_inventory.sql i tabellen d1_migrations.
DROP TABLE IF EXISTS import_review;
DROP TABLE IF EXISTS import_created;
DROP TABLE IF EXISTS import_runs;
DROP TABLE IF EXISTS inv_tasks;
DROP TABLE IF EXISTS inv_payments;
DROP TABLE IF EXISTS inv_reservations;
DROP TABLE IF EXISTS inv_order_line_items;
DROP TABLE IF EXISTS inv_order_lines;
DROP TABLE IF EXISTS inv_orders;
DROP TABLE IF EXISTS inv_listing_items;
DROP TABLE IF EXISTS inv_listings;
DROP TABLE IF EXISTS inventory_events;
DROP TABLE IF EXISTS inventory_items;
DROP TABLE IF EXISTS batch_receipts;
DROP TABLE IF EXISTS locations;
DROP INDEX IF EXISTS purchases_batch_code;
ALTER TABLE purchases DROP COLUMN closed_at;
ALTER TABLE purchases DROP COLUMN batch_code;
