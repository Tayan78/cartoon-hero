-- Lelutalli: besök per dag, sida, språk, land och källa. Bara summor – inga IP-adresser,
-- inga cookies, inget som identifierar en besökare. entrances = sidan var den första i
-- besöket (kom utifrån), views = alla sidvisningar.
CREATE TABLE IF NOT EXISTS site_views (
  day TEXT NOT NULL,
  path TEXT NOT NULL,
  lang TEXT NOT NULL,
  country TEXT NOT NULL,
  source TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  entrances INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, path, lang, country, source)
);
