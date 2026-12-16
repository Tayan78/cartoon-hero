-- Nollställer klick och besök på Lelutalli: robotar följde köpknapparna (en per annons och
-- dag) och några robotar räknades som besök. Från och med nu räknas bara anrop från sajtens
-- egna sidor (Referer) och inte kända robotar.
DELETE FROM site_clicks;
DELETE FROM site_views;
