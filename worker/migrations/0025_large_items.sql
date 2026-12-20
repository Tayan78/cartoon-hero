-- Stall, byggnader och fordon (P1). Bara tillägg: befintliga exemplar, inköp och
-- kostnader ändras inte. Vanliga exemplar har NULL i alla nya kolumner.

-- Genomgång: NULL = vanligt exemplar; ej_kontrollerat / saknar_delar / klar.
ALTER TABLE inventory_items ADD COLUMN check_status TEXT;
ALTER TABLE inventory_items ADD COLUMN completeness TEXT;  -- fri text, NULL = okänd
ALTER TABLE inventory_items ADD COLUMN missing TEXT;       -- JSON [{article, name, qty}]
ALTER TABLE inventory_items ADD COLUMN note TEXT;          -- historik, t.ex. tidigare pris (aldrig ett förifyllt värde)
-- Två skilda frågor som aldrig blandas ihop:
--   calc_status  var det med i den ursprungliga budkalkylen?  med / utanför / NULL = okänt
--   alloc_rule   hur kostnaden fördelas:  andel (lika andel) / oklar (fördelningen preliminär)
--                / saknas (ingående lager utan anskaffningskostnad)
ALTER TABLE inventory_items ADD COLUMN calc_status TEXT;
ALTER TABLE inventory_items ADD COLUMN alloc_rule TEXT;

-- Reservdel monterad på ett exemplar: uttaget pekar på exemplaret.
ALTER TABLE inv_qty_moves ADD COLUMN item_id TEXT;
CREATE INDEX IF NOT EXISTS inv_qty_item ON inv_qty_moves (item_id);
