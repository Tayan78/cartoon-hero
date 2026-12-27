-- Tar bort Gemini i Snabbvärdera. Lägg tillbaka den äldre koden först och exportera gemini_runs om du vill ha
-- kvar resultaten. Sparade värderingar i quick_lots ligger kvar.
DROP TABLE IF EXISTS gemini_runs;
ALTER TABLE analysis_settings DROP COLUMN gemini;
DELETE FROM d1_migrations WHERE name = '0039_gemini_quick.sql';
