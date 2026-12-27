-- Räkna med Gemini på annonskortet (docs/GALLRING.md). Huvudbrytaren gemini från 0039 gäller fortfarande överst.
-- Återställning: worker/rollback/0040_partier_gemini.down.sql.
ALTER TABLE analysis_settings ADD COLUMN gemini_tradera INTEGER NOT NULL DEFAULT 0; -- bilder från Tradera: av tills du slår på
ALTER TABLE analysis_settings ADD COLUMN gemini_vinted INTEGER NOT NULL DEFAULT 1;
ALTER TABLE analysis_settings ADD COLUMN gemini_blocket INTEGER NOT NULL DEFAULT 1;
ALTER TABLE analysis_settings ADD COLUMN gemini_cap_ukr INTEGER NOT NULL DEFAULT 50000000; -- månadens tak, miljondels kronor

-- Annonsen som analyserades, "källa:id". NULL = egna bilder i Snabbvärdera.
ALTER TABLE gemini_runs ADD COLUMN ad_key TEXT;
ALTER TABLE quick_lots ADD COLUMN ad_key TEXT;
CREATE INDEX IF NOT EXISTS gemini_runs_ad ON gemini_runs (ad_key) WHERE ad_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS quick_lots_ad ON quick_lots (ad_key, created_at) WHERE ad_key IS NOT NULL;
