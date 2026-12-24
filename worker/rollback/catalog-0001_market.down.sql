-- Tar bort produktregistret. Granskningar och egna titlar försvinner; exportera dem först.
-- Bilderna i R2 och resten av katalogen rörs inte.
DROP TABLE IF EXISTS item_localizations;
DROP TABLE IF EXISTS market_link_events;
DROP TABLE IF EXISTS market_item_links;
DROP TABLE IF EXISTS market_unavailable_urls;
DROP TABLE IF EXISTS market_option_images;
DROP TABLE IF EXISTS market_options;
DROP TABLE IF EXISTS market_listing_images;
DROP TABLE IF EXISTS reference_images;
DROP TABLE IF EXISTS market_prices;
DROP TABLE IF EXISTS market_raw;
DROP TABLE IF EXISTS market_listings;
DROP TABLE IF EXISTS market_sources;
DROP TABLE IF EXISTS market_import_log;
DROP TABLE IF EXISTS market_import_runs;
DROP TABLE IF EXISTS market_state;
DELETE FROM d1_migrations WHERE name = '0001_market.sql';
