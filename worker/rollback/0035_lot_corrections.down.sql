-- Tar bort dina rättelser. Exportera analysis_corrections först om du vill behålla dem.
DROP INDEX IF EXISTS analysis_corrections_ad;
DROP TABLE IF EXISTS analysis_corrections;
DELETE FROM d1_migrations WHERE name = '0035_lot_corrections.sql';
