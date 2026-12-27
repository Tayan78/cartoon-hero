-- Tar bort gränsen för gamla annonser. Stäng av den automatiska värderingen först och lägg tillbaka den äldre koden,
-- annars börjar kön på gamla annonser när den slås på.
ALTER TABLE analysis_settings DROP COLUMN paused_at;
ALTER TABLE analysis_settings DROP COLUMN resumed_at;
DELETE FROM d1_migrations WHERE name = '0038_valuation_pause.sql';
