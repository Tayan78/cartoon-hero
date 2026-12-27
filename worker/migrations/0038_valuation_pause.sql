-- Pausen för den automatiska värderingen (docs/ANALYSKO.md). Två nya kolumner, inga data ändras i övrigt.
-- Återställning: worker/rollback/0038_valuation_pause.down.sql.
ALTER TABLE analysis_settings ADD COLUMN paused_at TEXT;   -- senaste gången värderingen stängdes av
ALTER TABLE analysis_settings ADD COLUMN resumed_at TEXT;  -- annonser som upptäckts tidigare än så analyseras aldrig automatiskt
UPDATE analysis_settings SET paused_at = updated_at WHERE enabled = 0;
