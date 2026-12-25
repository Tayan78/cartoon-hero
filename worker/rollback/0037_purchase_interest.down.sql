-- Tar bort köpbedömningarna och reglerna. Exportera analysis_interest först om du vill behålla dem.
DROP INDEX IF EXISTS analysis_interest_ad;
DROP TABLE IF EXISTS analysis_interest;
ALTER TABLE analysis_settings DROP COLUMN rules;
DELETE FROM d1_migrations WHERE name = '0037_purchase_interest.sql';
