-- Nollställer klick och besök på Lelutalli: robotar följde köpknapparna (en per annons och
-- dag) och några robotar räknades som besök. Tabellerna byggs om med enhet (mobil, dator,
-- surfplatta), land och stad. Bara summor – inga IP-adresser och inget som identifierar en
-- besökare.
DROP TABLE IF EXISTS site_clicks;
CREATE TABLE site_clicks (
  day TEXT NOT NULL,
  item_id TEXT NOT NULL,
  lang TEXT NOT NULL,
  device TEXT NOT NULL,
  country TEXT NOT NULL,
  city TEXT NOT NULL,
  clicks INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, item_id, lang, device, country, city)
);
DROP TABLE IF EXISTS site_views;
CREATE TABLE site_views (
  day TEXT NOT NULL,
  path TEXT NOT NULL,
  lang TEXT NOT NULL,
  country TEXT NOT NULL,
  city TEXT NOT NULL,
  device TEXT NOT NULL,
  source TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  entrances INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, path, lang, country, city, device, source)
);
