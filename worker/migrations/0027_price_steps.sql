-- Prisstegen: automatiska prissänkningar på Tradera (fastpris) och annonsbudgeten per månad.
-- Allt startar i simulering. Inga priser ändras förrän läget slås på i appen.

-- Inställningar (en rad, JSON): läge, paus, regler per produktgrupp, minimi-TB, emballage m.m.
CREATE TABLE IF NOT EXISTS ps_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,  -- regelversion, ökar vid varje sparning
  updated_at TEXT NOT NULL
);

-- Baspris och läge per lagerexemplar. start_price_ore = Tradera-priset före första sänkningen.
CREATE TABLE IF NOT EXISTS ps_base (
  item_id TEXT PRIMARY KEY,            -- lagerexemplar (S00124)
  start_price_ore INTEGER,
  start_source TEXT,                   -- observerad / granskad / import
  last_price_ore INTEGER,              -- senast bekräftade pris från prisjobbet (eller återupptaget pris)
  last_step INTEGER NOT NULL DEFAULT 0,
  manual_floor_ore INTEGER,
  paused_at TEXT,
  pause_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Annonsperioder på Tradera (en per annons-id). Används för aktiva dagar och annonsbudgeten.
CREATE TABLE IF NOT EXISTS ps_periods (
  period_id TEXT PRIMARY KEY,          -- Traderas annons-id: varje start/omstart är en ny period
  item_id TEXT,                        -- lagerexemplar om annonsen är säkert kopplad
  start_at TEXT NOT NULL,
  end_at TEXT,                         -- planerad eller faktisk sluttid
  ended INTEGER NOT NULL DEFAULT 0,
  sold INTEGER NOT NULL DEFAULT 0,
  kind TEXT,                           -- ny / omstart / repetition / okänd
  source TEXT NOT NULL,                -- tradera_aktiv / tradera_såld / app
  month TEXT NOT NULL,                 -- startmånad i Europe/Stockholm (YYYY-MM)
  seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ps_periods_item ON ps_periods (item_id);
CREATE INDEX IF NOT EXISTS ps_periods_month ON ps_periods (month);

-- Reserverade starter per månad (atomisk reservation före en planerad start).
CREATE TABLE IF NOT EXISTS ps_reservations (
  key TEXT PRIMARY KEY,                -- unik nyckel för den planerade starten
  month TEXT NOT NULL,
  kind TEXT NOT NULL,                  -- ny / omstart / paket
  status TEXT NOT NULL,                -- reserverad / bekräftad / släppt
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ps_reservations_month ON ps_reservations (month, status);

-- Körningar och förslag/ändringar.
CREATE TABLE IF NOT EXISTS ps_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  mode TEXT NOT NULL,                  -- sim / approve / auto
  rule_version INTEGER NOT NULL,
  summary TEXT                         -- JSON
);
CREATE TABLE IF NOT EXISTS ps_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  rule_version INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  listing_id TEXT,
  grp TEXT,
  title TEXT,
  start_price_ore INTEGER,
  days INTEGER,
  step INTEGER,
  pct INTEGER,
  before_ore INTEGER,
  after_ore INTEGER,
  floor_ore INTEGER,
  tb_ore INTEGER,
  status TEXT NOT NULL,                -- förslag / hoppad / skickas / bekräftad / osäker / fel / avbruten / ångrad
  reason TEXT,
  flags TEXT,                          -- JSON: jump, decision, missing_cost …
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ps_changes_run ON ps_changes (run_id);
CREATE INDEX IF NOT EXISTS ps_changes_item ON ps_changes (item_id, step);

-- Lås: högst en skrivning per exemplar och steg, även vid parallella jobb.
CREATE TABLE IF NOT EXISTS ps_locks (
  item_id TEXT NOT NULL,
  step INTEGER NOT NULL,
  change_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (item_id, step)
);
