-- Rollback för catalog 0002 (körs bara för hand). Dina godkända kopplingar ligger i market_item_links och finns kvar.
DROP VIEW IF EXISTS image_references;
DROP TABLE IF EXISTS market_rejected_models;
DROP TABLE IF EXISTS market_suggestions;
DROP TABLE IF EXISTS market_suggestion_runs;
DROP TABLE IF EXISTS image_vectors;
DELETE FROM market_state WHERE key = 'suggestions';
DELETE FROM d1_migrations WHERE name = '0002_image_match.sql';
