-- Bildanalysen och de sparade ursprungsvärderingarna (docs/BILDANALYS.md). Nya tabeller och en ny
-- kolumn i analysis_settings: annonserna och all annan historik är orörda.
-- Återställning: worker/rollback/0034_lot_images.down.sql.

-- En rad per annons med bilder. Fylls av analyskön, töms av tjänsten i worker-bild/.
CREATE TABLE IF NOT EXISTS image_jobs (
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  status TEXT NOT NULL,             -- vantar | pagar | klar | fel | borta | for_gammal
  input_key TEXT NOT NULL,          -- bildanalysens version och bildernas fingeravtryck
  urls TEXT,                        -- JSON, bara tills bilderna är lästa. Töms sedan.
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  error TEXT,
  result TEXT,                      -- JSON: antal per grupp. Aldrig bilder eller bildlänkar.
  PRIMARY KEY (source, external_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS image_jobs_due ON image_jobs (status, next_at);

-- Den första färdiga värderingen per annons, med pris och schabloner som de var då.
-- Skrivs en gång och ändras eller gallras aldrig: den är facit mot verkligt utfall.
CREATE TABLE IF NOT EXISTS analysis_forecasts (
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL,             -- klar | antal_saknas | pris_saknas | prisgrund_oklar
  profit_ore INTEGER,
  roi_percent INTEGER,
  data TEXT NOT NULL,               -- JSON: annonsens pris, antal, kalkyl, schabloner, modellpriser, versioner
  PRIMARY KEY (source, external_id)
) WITHOUT ROWID;

-- Bildanalysen på (1) eller av (0) för sig, utan att röra textanalysen.
ALTER TABLE analysis_settings ADD COLUMN vision INTEGER NOT NULL DEFAULT 1;
