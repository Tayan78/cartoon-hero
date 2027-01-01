-- Rollback för catalog 0003 (körs bara för hand). Registret över ryttare och människor
-- försvinner; exportera det först. Lagerexemplaren behåller ID och namn (databasen loppis).
DROP TABLE IF EXISTS person_posts;
DROP TABLE IF EXISTS person_images;
DROP TABLE IF EXISTS person_sets;
DROP TABLE IF EXISTS person_aliases;
DROP TABLE IF EXISTS person_models;
DELETE FROM d1_migrations WHERE name = '0003_personer.sql';
