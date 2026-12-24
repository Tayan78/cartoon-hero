-- Köparens land (två bokstäver, t.ex. FI). NULL = okänt. Aldrig namn, adress eller ort.
ALTER TABLE sales ADD COLUMN buyer_country TEXT;
ALTER TABLE own_sales ADD COLUMN buyer_country TEXT;
