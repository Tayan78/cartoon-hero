-- Tar bort Snabbvärderas tabeller. Exportera quick_lots först: värderingarna går inte att räkna fram igen.
-- Inköp som registrerats från en värdering ligger i purchases och påverkas inte.
DROP TABLE IF EXISTS quick_photos;
DROP TABLE IF EXISTS quick_lots;
DELETE FROM d1_migrations WHERE name = '0036_quick_lots.sql';
