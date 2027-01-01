-- Register över ryttare och övriga människor (docs/PRODUKTREGISTER.md, "Ryttare och människor").
-- Modellens ID (R0001 …) är permanent och återanvänds aldrig. Smeknamnet är ett sökord, inte
-- en nyckel: flera modeller får heta likadant, till exempel i olika färger.
CREATE TABLE IF NOT EXISTS person_models (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('ryttare', 'manniska')),
  nickname TEXT NOT NULL,
  variant TEXT,                 -- skiljer modeller med samma smeknamn, t.ex. "röd tröja"
  name_fi TEXT, name_sv TEXT,
  item_number TEXT,             -- NULL = modellen har inget känt artikelnummer
  status TEXT NOT NULL DEFAULT 'godkand' CHECK (status IN ('forslag', 'godkand', 'borttagen')),
  note TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_person_item ON person_models (item_number);

CREATE TABLE IF NOT EXISTS person_aliases (
  model_id TEXT NOT NULL REFERENCES person_models(id), alias TEXT NOT NULL,
  PRIMARY KEY (model_id, alias)
) WITHOUT ROWID;

-- Originalset och andra nummer som modellen förekommer i.
CREATE TABLE IF NOT EXISTS person_sets (
  model_id TEXT NOT NULL REFERENCES person_models(id), set_number TEXT NOT NULL,
  confirmed INTEGER NOT NULL DEFAULT 0, -- 0 = numret stod i en butiksrubrik, 1 = du har bekräftat det
  PRIMARY KEY (model_id, set_number)
) WITHOUT ROWID;

-- ref = butiksbildens sha256 (reference_images) eller adressen till din egen bild.
-- Butikernas bilder är bara referens och används aldrig i annonser.
CREATE TABLE IF NOT EXISTS person_images (
  model_id TEXT NOT NULL REFERENCES person_models(id), ref TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('butik', 'egen')),
  status TEXT NOT NULL DEFAULT 'kopplad' CHECK (status IN ('kopplad', 'avvisad')),
  main INTEGER NOT NULL DEFAULT 0,
  pid TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY (model_id, ref)
) WITHOUT ROWID;

-- Butiksposter som du har gått igenom i "Koppla bilder".
CREATE TABLE IF NOT EXISTS person_posts (
  pid TEXT PRIMARY KEY, decision TEXT NOT NULL CHECK (decision IN ('kopplad', 'ingen')),
  model_id TEXT, at TEXT NOT NULL
) WITHOUT ROWID;

-- 25 smeknamn ur butikernas rubriker, som förslag. Rätta, godkänn eller ta bort dem i appen.
INSERT OR IGNORE INTO person_models (id, kind, nickname, item_number, status, created_at, updated_at) VALUES
  ('R0001', 'ryttare', 'Aada', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0002', 'ryttare', 'Alina', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0003', 'ryttare', 'Eerika', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0004', 'ryttare', 'Elina', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0005', 'ryttare', 'Ella', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0006', 'ryttare', 'Emily', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0007', 'ryttare', 'Hannah', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0008', 'ryttare', 'Helmi', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0009', 'ryttare', 'Jemina', '42113', 'forslag', '2027-01-01', '2027-01-01'),
  ('R0010', 'ryttare', 'Krisella', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0011', 'ryttare', 'Lisa', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0012', 'ryttare', 'Mia', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0013', 'ryttare', 'Milla', '42162', 'forslag', '2027-01-01', '2027-01-01'),
  ('R0014', 'ryttare', 'Moona', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0015', 'ryttare', 'Paula', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0016', 'ryttare', 'Peppiina', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0017', 'ryttare', 'Roni', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0018', 'ryttare', 'Roosa', '42112', 'forslag', '2027-01-01', '2027-01-01'),
  ('R0019', 'ryttare', 'Sarah', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0020', 'ryttare', 'Siiri', '42163', 'forslag', '2027-01-01', '2027-01-01'),
  ('R0021', 'ryttare', 'Sini', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0022', 'ryttare', 'Sofia', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0023', 'ryttare', 'Sonja', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0024', 'ryttare', 'Veera', NULL, 'forslag', '2027-01-01', '2027-01-01'),
  ('R0025', 'ryttare', 'Vilma', NULL, 'forslag', '2027-01-01', '2027-01-01');
INSERT OR IGNORE INTO person_aliases (model_id, alias) VALUES ('R0003', 'Erika'), ('R0016', 'Pippina'), ('R0018', 'Rosa'), ('R0025', 'Wilma');
INSERT OR IGNORE INTO person_sets (model_id, set_number) VALUES
  ('R0001', '42020'), ('R0002', '42358'), ('R0003', '42093'), ('R0004', '42056'), ('R0004', '41434'), ('R0010', '40187'), ('R0012', '42518'),
  ('R0015', '42035'), ('R0016', '42021'), ('R0017', '40188'), ('R0020', '42111'), ('R0020', '42190'), ('R0021', '42002'), ('R0025', '42039'), ('R0025', '42363');
