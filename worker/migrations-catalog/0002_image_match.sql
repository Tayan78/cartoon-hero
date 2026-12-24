-- Bildvektorer för butiksbilder och modellförslag (docs/PRODUKTREGISTER.md, fas 3).
-- Appens egna referenser ligger kvar i figure_refs (databasen loppis) och ändras inte härifrån.
CREATE TABLE IF NOT EXISTS image_vectors (
  sha256 TEXT PRIMARY KEY,
  encoder TEXT NOT NULL,              -- bildmodell och version. Vektorer från olika modeller jämförs aldrig
  vec TEXT NOT NULL,                  -- 768 × float16 i base64, samma kodning som figure_refs
  cropped INTEGER NOT NULL DEFAULT 0, -- 1 = bakgrunden beskars bort
  created_at TEXT NOT NULL
);

-- En körning av förslagen. Den senast färdiga gäller (market_state 'suggestions').
CREATE TABLE IF NOT EXISTS market_suggestion_runs (
  run INTEGER PRIMARY KEY AUTOINCREMENT,
  encoder TEXT NOT NULL, status TEXT NOT NULL, -- laddar | klar
  expected INTEGER NOT NULL, stats TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS market_suggestions (
  run INTEGER NOT NULL, pid TEXT NOT NULL, rank INTEGER NOT NULL,
  item_number TEXT NOT NULL,
  item_id INTEGER,                    -- NULL = numret finns inte (entydigt) i katalogen
  score REAL NOT NULL,                -- beräknad sannolikhet 0–1
  level TEXT NOT NULL,                -- hog | medel | lag
  grp TEXT NOT NULL,                  -- hastar | ryttare | djur | tillbehor
  source TEXT NOT NULL,               -- bild | nummer (posten har ett nummer som saknas i katalogen)
  reasons TEXT NOT NULL DEFAULT '[]',
  ref_sha TEXT, ref_url TEXT,         -- bilden som liknade mest
  PRIMARY KEY (run, pid, rank)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS ix_ms_queue ON market_suggestions (run, rank, grp, score);

-- Förslag du har sagt nej till. Samma modell föreslås inte igen för posten.
CREATE TABLE IF NOT EXISTS market_rejected_models (
  pid TEXT NOT NULL, item_number TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY (pid, item_number)
) WITHOUT ROWID;

-- Bilder som kan användas, uppdelade efter hur säker modellen är.
--   verifierad = du har godkänt posten · kandidat = numret i rubriken stämmer · okand = ingen modell än
CREATE VIEW IF NOT EXISTS image_references AS
SELECT v.sha256, v.encoder, l.version, l.pid,
  CASE WHEN l.kind = 'del_av_set' THEN 'okand' WHEN k.status = 'verified' THEN 'verifierad' WHEN k.status = 'candidate' THEN 'kandidat' ELSE 'okand' END AS tier,
  CASE WHEN l.kind <> 'del_av_set' AND k.status IN ('verified', 'candidate') THEN k.item_id END AS item_id,
  CASE WHEN l.kind <> 'del_av_set' AND k.status IN ('verified', 'candidate') THEN k.item_number END AS item_number
FROM image_vectors v
JOIN reference_images i ON i.sha256 = v.sha256 AND i.blocked IS NULL
JOIN market_listing_images x ON x.sha256 = v.sha256
JOIN market_listings l ON l.version = x.version AND l.pid = x.pid AND l.kind NOT IN ('merch', 'presentkort', 'extern')
JOIN market_item_links k ON k.pid = l.pid AND k.status <> 'rejected';
