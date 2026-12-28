-- Tar bort kopplingen mellan annonser och Gemini. Lägg tillbaka den äldre koden först. Osparade analyser av
-- annonser raderas då av den äldre koden efter ett dygn. Kostnaderna i gemini_runs ligger kvar.
DROP INDEX IF EXISTS quick_lots_ad;
DROP INDEX IF EXISTS gemini_runs_ad;
ALTER TABLE quick_lots DROP COLUMN ad_key;
ALTER TABLE gemini_runs DROP COLUMN ad_key;
ALTER TABLE analysis_settings DROP COLUMN gemini_cap_ukr;
ALTER TABLE analysis_settings DROP COLUMN gemini_blocket;
ALTER TABLE analysis_settings DROP COLUMN gemini_vinted;
ALTER TABLE analysis_settings DROP COLUMN gemini_tradera;
DELETE FROM d1_migrations WHERE name = '0040_partier_gemini.sql';
