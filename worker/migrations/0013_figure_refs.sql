-- Referenser för figurigenkänningen: ett fingeravtryck (DINOv2-small, 384 tal som
-- float16 i base64) per bild, med modellnumret bilden visar. Källor: Tradera-annonser
-- kopplade till exakt en modell (bilden länkas, kopieras inte) och dina godkända annonser.
CREATE TABLE IF NOT EXISTS figure_refs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref_key TEXT NOT NULL UNIQUE,   -- tradera:<annons-id> / ad:<appens annons-id>
  model TEXT NOT NULL,            -- grundnummer, t.ex. 13773
  source TEXT,                    -- tradera / egen
  image_url TEXT,
  vec TEXT NOT NULL,              -- base64, 384 × float16
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS figure_refs_model ON figure_refs (model);
