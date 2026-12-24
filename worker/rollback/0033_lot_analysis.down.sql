-- Återställer 0033_lot_analysis.sql. Tar bara bort analyskön, dess inställningar och pristabellen.
DROP TABLE IF EXISTS analysis_jobs;
DROP TABLE IF EXISTS analysis_settings;
DROP TABLE IF EXISTS model_prices;
DELETE FROM d1_migrations WHERE name = '0033_lot_analysis.sql';
