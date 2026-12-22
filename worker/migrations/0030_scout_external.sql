-- Blocket och Vinted i Inköparen (docs/EXTERNA-KALLOR.md). Bara nya tabeller: scout_hits
-- och all Tradera-historik är orörda. Återställning: worker/rollback/0030_scout_external.down.sql.

-- En rad per annons och källa. data = övriga fält som JSON (lib/external/compare.js).
CREATE TABLE IF NOT EXISTS scout_external (
  source TEXT NOT NULL,            -- blocket | vinted
  external_id TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  origin TEXT NOT NULL,            -- baseline | import | shadow | live | manual
  tier TEXT NOT NULL,              -- granska_forst | kolla_bild | lag
  title TEXT,                      -- gallras efter en tid (null = gallrad)
  data TEXT NOT NULL,
  label TEXT,                      -- rakna | ointressant | oklar | redan_sald
  labeled_at TEXT,
  PRIMARY KEY (source, external_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS scout_external_first ON scout_external (first_seen);

-- En rad per källa: baslinje och senaste körning per sökning samt hälsa (JSON).
-- revision hindrar att två samtidiga körningar skriver över varandra.
CREATE TABLE IF NOT EXISTS scout_search_state (
  source TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  state TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS scout_events (
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  type TEXT NOT NULL,              -- NEW_TO_US | PRICE_ADDED | PRICE_DROP | SEK_DROP | TITLE_CHANGED
  previous_ore INTEGER,
  price_ore INTEGER,
  at TEXT NOT NULL,
  PRIMARY KEY (source, external_id, revision, type)
) WITHOUT ROWID;

-- Mellanlager för körningar i flera delar. Töms när körningen är klar.
CREATE TABLE IF NOT EXISTS scout_parts (
  source TEXT NOT NULL,
  run_id TEXT NOT NULL,
  part INTEGER NOT NULL,
  at TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (source, run_id, part)
) WITHOUT ROWID;
