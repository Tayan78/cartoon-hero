-- De delar av katalogdatabasen som appen läser (samma kolumner som i Cloudflare, utan data).
CREATE TABLE IF NOT EXISTS item (item_id INTEGER PRIMARY KEY, item_number TEXT NOT NULL, base_number INTEGER, variant_code TEXT, name_en TEXT, animal_group TEXT, animal_group_sv TEXT,
  animal TEXT, animal_sv TEXT, breed TEXT, breed_sv TEXT, name_de TEXT, name_sv TEXT, animal_category TEXT, sex_age TEXT, item_type TEXT, release_year INTEGER, retired_year INTEGER,
  status TEXT, data_flag TEXT, series TEXT, sub_series TEXT, notes TEXT, classify_rule TEXT, catalog_years TEXT, catalog_first INTEGER, catalog_last INTEGER, catalog_note TEXT,
  name_sv_source TEXT, sex_age_sv TEXT, variant_sv TEXT, line TEXT, years_text TEXT, status_norm TEXT, title_sv TEXT);
CREATE INDEX IF NOT EXISTS ix_item_number ON item(item_number);
CREATE INDEX IF NOT EXISTS ix_item_base ON item(base_number);
CREATE TABLE IF NOT EXISTS "set" (set_number TEXT PRIMARY KEY, name_en TEXT, part_lines INTEGER, pieces INTEGER, manual_file TEXT);
CREATE TABLE IF NOT EXISTS sales_order (order_id INTEGER PRIMARY KEY, channel TEXT NOT NULL, external_order_id TEXT, sold_at TEXT, paid_at TEXT, buyer_ref TEXT, item_count INTEGER,
  order_value_sek REAL, shipping_sek REAL, fee_sek REAL, status TEXT, source_mail TEXT, note TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS sale (sale_id INTEGER PRIMARY KEY, order_id INTEGER, listing_id INTEGER, inventory_id INTEGER, item_id INTEGER, part_id TEXT, channel TEXT, sold_at TEXT,
  product_name TEXT, category_sv TEXT, brand TEXT, quantity INTEGER DEFAULT 1, price_sek REAL, list_price_sek REAL, price_type TEXT, external_item_id TEXT, note TEXT);
CREATE INDEX IF NOT EXISTS ix_sale_item ON sale(item_id);
-- Wranglers egen tabell (behövs av återställningen).
CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT);
