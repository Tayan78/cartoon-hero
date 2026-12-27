-- Gemini i Snabbvärdera (docs/SNABBVARDERA.md). Avstängd tills du slår på den i Drift.
-- Återställning: worker/rollback/0039_gemini_quick.down.sql.
ALTER TABLE analysis_settings ADD COLUMN gemini INTEGER NOT NULL DEFAULT 0;

-- Ett anrop per rad, med samma id som värderingen. Raden är också kostnadsspärren: reserved_ukr räknas mot
-- månadens tak tills den verkliga kostnaden är känd. Raderas aldrig automatiskt. Innehåller inga bilder.
CREATE TABLE IF NOT EXISTS gemini_runs (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  month TEXT NOT NULL,               -- YYYY-MM (UTC)
  status TEXT NOT NULL,              -- pagar | klar | fel | cache (svaret återanvändes utan anrop)
  cache_key TEXT NOT NULL,           -- bilderna i ordning, modell, prompt, schema och inställningar
  mode TEXT NOT NULL,                -- samma | olika
  images INTEGER NOT NULL,
  model TEXT NOT NULL,
  model_version TEXT,                -- versionen Google uppgav i svaret
  prompt_version INTEGER NOT NULL,
  schema_version INTEGER NOT NULL,
  reserved_ukr INTEGER NOT NULL,     -- högsta möjliga kostnad, miljondels kronor
  cost_ukr INTEGER,                  -- verklig kostnad. NULL = okänd: reservationen räknas
  tokens_in INTEGER,
  tokens_out INTEGER,
  tokens_thought INTEGER,
  ms INTEGER,                        -- Googles svarstid
  result TEXT,                       -- JSON: det kontrollerade svaret
  error TEXT
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS gemini_runs_month ON gemini_runs (month);
CREATE INDEX IF NOT EXISTS gemini_runs_key ON gemini_runs (cache_key, created_at);
