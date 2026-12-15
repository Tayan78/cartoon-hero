-- Nollställer klicken på Lelutallis köpknapp. Allt som räknats före lanseringen var
-- ägarens egna testklick; från och med nu räknas inte klick från ägarens enheter (own=1).
DELETE FROM site_clicks;
