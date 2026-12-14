-- Finlandssajten: klick på "Osta Traderasta" per dag, annons och språk (inga personuppgifter).
CREATE TABLE IF NOT EXISTS site_clicks (
  day TEXT NOT NULL,
  item_id TEXT NOT NULL,
  lang TEXT NOT NULL,
  clicks INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, item_id, lang)
);
