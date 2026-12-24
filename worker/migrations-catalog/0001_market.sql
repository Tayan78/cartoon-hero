-- Produktregistret i katalogdatabasen "schleich" (docs/PRODUKTREGISTER.md). Bara nya tabeller:
-- item, set, part, sale och sales_order rörs inte.
-- Inga främmande nycklar mot item: katalogen underhålls utanför appen och kan byggas om.
-- Kopplingen sparar därför både item_id och item_number, och gäller bara när båda stämmer.
-- Återställning: worker/rollback/catalog-0001_market.down.sql.

-- Aktiv importversion och importnyckelns kontrollsumma.
CREATE TABLE IF NOT EXISTS market_state (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL
) WITHOUT ROWID;

-- En version per dataset. Samma dataset (hash) ger aldrig en ny version.
CREATE TABLE IF NOT EXISTS market_import_runs (
  version INTEGER PRIMARY KEY AUTOINCREMENT,
  dataset_hash TEXT NOT NULL UNIQUE,
  snapshot TEXT NOT NULL,             -- insamlingsdatum
  status TEXT NOT NULL,               -- laddar | klar | aktiv | ersatt
  expected TEXT NOT NULL,             -- JSON: antal rader per tabell enligt källan
  result TEXT,                        -- JSON: avstämning vid senaste aktiveringen
  started_at TEXT NOT NULL,
  activated_at TEXT
);
CREATE TABLE IF NOT EXISTS market_import_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version INTEGER,
  at TEXT NOT NULL,
  part TEXT NOT NULL,                 -- bild | arkiv | avstamning
  ref TEXT,                           -- filnamn eller tabell
  message TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS market_sources (
  version INTEGER NOT NULL, store TEXT NOT NULL, name TEXT NOT NULL, country TEXT NOT NULL, origin TEXT,
  PRIMARY KEY (version, store)
) WITHOUT ROWID;

-- En butikspost är ett erbjudande, inte ett exemplar i lager.
CREATE TABLE IF NOT EXISTS market_listings (
  version INTEGER NOT NULL,
  pid TEXT NOT NULL,                  -- butiksprefix + butikens id
  store TEXT NOT NULL,
  source_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  category TEXT,
  url TEXT,
  sku TEXT,
  model_candidate TEXT,               -- text, med eventuellt suffix
  match_status TEXT,
  number_hints TEXT,                  -- 13753|13846
  tagged_new INTEGER,                 -- 1 = märkt som ny. Tomt eller 0 bevisar inte begagnat
  kind TEXT NOT NULL,                 -- figur | set | del_av_set | tillbehor | presentkort | merch | extern
  norm TEXT NOT NULL,                 -- rubrik och nummer utan accenter, för sökning
  PRIMARY KEY (version, pid)
);
CREATE INDEX IF NOT EXISTS ix_ml_model ON market_listings (version, model_candidate);

-- Butikens egna råsvar. Egen tabell så att sökningen aldrig läser dem.
CREATE TABLE IF NOT EXISTS market_raw (
  version INTEGER NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, json TEXT NOT NULL,
  PRIMARY KEY (version, kind, ref)
);

CREATE TABLE IF NOT EXISTS market_prices (
  version INTEGER NOT NULL,
  pid TEXT NOT NULL,
  price_type TEXT NOT NULL,           -- listing = butikens utropspris, aldrig ett slutpris
  observed_on TEXT NOT NULL,          -- med källans precision
  currency TEXT NOT NULL,
  low_minor INTEGER NOT NULL,         -- minsta valutaenhet
  high_minor INTEGER NOT NULL,
  available INTEGER,                  -- NULL = okänt
  PRIMARY KEY (version, pid, price_type),
  CHECK (low_minor <= high_minor)
);
CREATE INDEX IF NOT EXISTS ix_mp_history ON market_prices (pid, observed_on);

-- Bilder identifieras av innehållet (SHA-256) och delas mellan versioner och annonser.
CREATE TABLE IF NOT EXISTS reference_images (
  sha256 TEXT PRIMARY KEY,
  width INTEGER, height INTEGER,
  bytes INTEGER NOT NULL,
  mime TEXT,                          -- läst ur filen vid uppladdningen
  archive TEXT NOT NULL,
  path TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'saknas', -- saknas | redo | fel
  error TEXT,
  ready_at TEXT,
  blocked TEXT                        -- skäl; bilden används inte som referens
);
CREATE TABLE IF NOT EXISTS market_listing_images (
  version INTEGER NOT NULL, pid TEXT NOT NULL, position INTEGER NOT NULL, sha256 TEXT NOT NULL,
  source_url TEXT, role TEXT, alt TEXT,
  PRIMARY KEY (version, pid, position)
);
CREATE INDEX IF NOT EXISTS ix_mli_sha ON market_listing_images (sha256);

CREATE TABLE IF NOT EXISTS market_options (
  version INTEGER NOT NULL, oid TEXT NOT NULL, pid TEXT NOT NULL, label TEXT,
  price_minor INTEGER, available INTEGER, confirmed INTEGER, -- NULL = okänt
  PRIMARY KEY (version, oid)
);
CREATE INDEX IF NOT EXISTS ix_mo_pid ON market_options (version, pid);
CREATE TABLE IF NOT EXISTS market_option_images (
  version INTEGER NOT NULL, oid TEXT NOT NULL, sha256 TEXT NOT NULL,
  PRIMARY KEY (version, oid, sha256)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS market_unavailable_urls (
  version INTEGER NOT NULL, url TEXT NOT NULL, store TEXT NOT NULL, http_status INTEGER,
  PRIMARY KEY (version, url)
) WITHOUT ROWID;

-- Butikspost → modell. Gäller över importer: verifierad och avvisad skrivs aldrig över av en import.
CREATE TABLE IF NOT EXISTS market_item_links (
  pid TEXT PRIMARY KEY,
  status TEXT NOT NULL,               -- candidate | unmatched | ambiguous | review | verified | rejected
  item_id INTEGER, item_number TEXT,
  candidates TEXT,                    -- JSON: item_id när numret finns på flera
  set_number TEXT,                    -- numret finns i tabellen set
  method TEXT NOT NULL,               -- nummer | manuell
  reason TEXT,
  reviewer TEXT, reviewed_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS ix_mil_item ON market_item_links (item_id);
CREATE INDEX IF NOT EXISTS ix_mil_status ON market_item_links (status);
CREATE TABLE IF NOT EXISTS market_link_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pid TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL,
  from_status TEXT, to_status TEXT NOT NULL, from_item INTEGER, to_item INTEGER, note TEXT
);
CREATE INDEX IF NOT EXISTS ix_mle_pid ON market_link_events (pid);

-- Namn och annonstitlar per språk. Svenska läses ur item om du inte sparat en egen.
CREATE TABLE IF NOT EXISTS item_localizations (
  item_id INTEGER NOT NULL, lang TEXT NOT NULL,
  item_number TEXT NOT NULL,
  name TEXT, title TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]', -- JSON: butikernas originaltitlar
  source TEXT NOT NULL,               -- pid eller "manuell"
  status TEXT NOT NULL,               -- suggested | approved
  locked INTEGER NOT NULL DEFAULT 0,  -- 1 = importen ändrar inte titeln
  updated_at TEXT NOT NULL,
  PRIMARY KEY (item_id, lang)
) WITHOUT ROWID;
