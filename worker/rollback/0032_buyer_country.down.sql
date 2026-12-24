-- Rollback för 0032 (körs bara för hand). Registrerade länder försvinner.
ALTER TABLE own_sales DROP COLUMN buyer_country;
ALTER TABLE sales DROP COLUMN buyer_country;
