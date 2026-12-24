-- Analyskön och pristabellen till Inköparens kalkyl (docs/ANALYSKO.md). Bara nya tabeller:
-- scout_hits, scout_external och all annan historik är orörda.
-- Återställning: worker/rollback/0033_lot_analysis.down.sql.

-- En rad per annons. Primärnyckeln gör att samma annons aldrig ligger två gånger i kön.
CREATE TABLE IF NOT EXISTS analysis_jobs (
  source TEXT NOT NULL,             -- tradera | blocket | vinted
  external_id TEXT NOT NULL,
  first_seen TEXT NOT NULL,         -- när bevakningen såg annonsen
  status TEXT NOT NULL,             -- vantar | pagar | klar | fel | borta | for_gammal
  input_key TEXT NOT NULL,          -- analysversion och innehåll. Pris och bud ingår inte.
  attempts INTEGER NOT NULL DEFAULT 0,
  runs INTEGER NOT NULL DEFAULT 0,  -- färdiga analyser (tak mot annonser som ändras om och om igen)
  next_at TEXT NOT NULL,            -- tidigast nästa försök. Under körning: när försöket räknas som avbrutet.
  updated_at TEXT NOT NULL,
  error TEXT,
  result TEXT,                      -- JSON: antal, modellnummer, frakt. Aldrig rubrik, text eller säljare.
  PRIMARY KEY (source, external_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS analysis_jobs_due ON analysis_jobs (status, next_at);

-- Dina schabloner och av/på (en rad).
CREATE TABLE IF NOT EXISTS analysis_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 1,
  data TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  prices_day TEXT                   -- dygnet då pristabellen senast räknades om
);
INSERT OR IGNORE INTO analysis_settings (id, updated_at) VALUES (1, '');

-- Sålda styckannonser per modellnummer, omräknad en gång per dygn ur listings.
CREATE TABLE IF NOT EXISTS model_prices (
  model_number TEXT PRIMARY KEY,
  n INTEGER NOT NULL,
  p25 INTEGER NOT NULL,             -- kr
  median INTEGER NOT NULL,
  updated_at TEXT NOT NULL
) WITHOUT ROWID;
