-- The entry fees and the sign-up deadline datasport.pl shows in the fee tables of
-- an event page, read by backend/src/scrapers/sources/datasport.js. Same columns
-- as the other scraper_* tables. scraper_datasport stays service_role-only.
ALTER TABLE public.scraper_datasport ADD COLUMN IF NOT EXISTS price_from numeric;
ALTER TABLE public.scraper_datasport ADD COLUMN IF NOT EXISTS price_to numeric;
ALTER TABLE public.scraper_datasport ADD COLUMN IF NOT EXISTS registration_deadline date;
