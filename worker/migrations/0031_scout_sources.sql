-- Drift av Blocket och Vinted i Inköparen (docs/EXTERNA-KALLOR.md). Bara nya tabeller.
-- Båda källorna är avstängda tills du slår på dem i appen (Drift).
-- Återställning: worker/rollback/0031_scout_sources.down.sql.
CREATE TABLE IF NOT EXISTS scout_sources (
  source TEXT PRIMARY KEY,
  mode TEXT NOT NULL DEFAULT 'off',   -- off | import | shadow | live
  alerts INTEGER NOT NULL DEFAULT 0,  -- 1 = notiser får skickas (kräver även live)
  next_at TEXT NOT NULL DEFAULT '',   -- tidigast nästa läsning
  last_at TEXT,                       -- senaste läsningen startade
  halted TEXT,                        -- skäl; källan står still tills du startar den
  fails INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
INSERT OR IGNORE INTO scout_sources (source) VALUES ('blocket'), ('vinted');

-- Notiser som ska skickas eller har skickats. En per annons och händelse.
CREATE TABLE IF NOT EXISTS scout_outbox (
  id TEXT PRIMARY KEY,                -- vinted:123:1:NEW_TO_US
  source TEXT NOT NULL,
  status TEXT NOT NULL,               -- vantar | skickas | skickad | misslyckad | osaker | stoppad | utgangen
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  message TEXT NOT NULL
) WITHOUT ROWID;
