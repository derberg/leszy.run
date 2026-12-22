-- The event type maratonypolskie.pl shows as a discipline icon on its listing
-- (ik_63 cross-country, ik_61 mountain -> trail; ik_70 -> ultra), read by
-- backend/src/scrapers/sources/maratonypolskie.js. Same shape as the other
-- scraper_* tables' event_types.
ALTER TABLE public.scraper_maratonypolskie ADD COLUMN IF NOT EXISTS event_types text[];
