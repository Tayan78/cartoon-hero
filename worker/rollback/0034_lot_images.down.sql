-- Tar bort bildanalysen och de sparade värderingarna. Exportera analysis_forecasts först om du vill
-- behålla dem: de går inte att räkna fram i efterhand.
DROP INDEX IF EXISTS image_jobs_due;
DROP TABLE IF EXISTS image_jobs;
DROP TABLE IF EXISTS analysis_forecasts;
ALTER TABLE analysis_settings DROP COLUMN vision;
DELETE FROM d1_migrations WHERE name = '0034_lot_images.sql';
