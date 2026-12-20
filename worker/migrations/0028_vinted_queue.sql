-- Vinted-kön: från mobilfoto till publicerad Vinted-annons (Annonser → Vinted).
-- Bara en ny tabell. Inga befintliga data ändras. Återställning:
-- worker/rollback/0028_vinted_queue.down.sql.
--
-- En rad per annonsutkast (ads.id). Kanalens grundrubrik i ads ändras aldrig:
-- Vinted-utkastets rubrik, text och pris sparas här. Publiceringen registreras först
-- när du trycker "Publicerad – nästa" (kopiering och bildhämtning ändrar ingen status).
CREATE TABLE IF NOT EXISTS vinted_queue (
  ad_id TEXT PRIMARY KEY,
  item_id TEXT,                         -- lager-ID (S00342) från annonsens inställningar
  position INTEGER NOT NULL,            -- ordning i kön; "Hoppa över" flyttar sist
  state TEXT NOT NULL DEFAULT 'redo',   -- redo / överhoppad / publicerad / borttagen
  title TEXT,                           -- Vinted-utkastets grundrubrik (NULL = annonsens)
  description TEXT,
  price INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  opened_at TEXT,                       -- senast öppnad i publiceringsvyn
  images_saved_at TEXT,
  images_sig TEXT,                      -- vilken bilduppsättning som sparades
  published_at TEXT,
  published_title TEXT,                 -- exakt publicerad rubrik
  published_price_ore INTEGER,
  url TEXT,
  external_id TEXT,                     -- Vinteds annons-ID när det gått att läsa ur länken
  listing_id INTEGER,                   -- inv_listings.id
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS vinted_queue_state ON vinted_queue (state, position);
CREATE INDEX IF NOT EXISTS vinted_queue_item ON vinted_queue (item_id);
