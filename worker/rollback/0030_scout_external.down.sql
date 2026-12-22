-- Behövs normalt inte: stäng av källorna i stället (SCOUT_BLOCKET och SCOUT_VINTED = off).
-- Tar bort alla Blocket- och Vinted-annonser i Inköparen och dina märkningar av dem.
-- Traderas tabell scout_hits berörs inte.
DROP TABLE IF EXISTS scout_parts;
DROP TABLE IF EXISTS scout_events;
DROP TABLE IF EXISTS scout_search_state;
DROP TABLE IF EXISTS scout_external;
