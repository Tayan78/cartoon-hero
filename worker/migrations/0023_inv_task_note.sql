-- Etapp 2: en förklaring på uppgifter som skapas automatiskt (t.ex. en Tradera-order
-- som inte kunde reservera sitt exemplar). Additiv, påverkar inget befintligt.
ALTER TABLE inv_tasks ADD COLUMN note TEXT;
