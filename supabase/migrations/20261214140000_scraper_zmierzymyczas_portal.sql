-- zmierzymyczas moved its 2027 editions to portal.zmierzymyczas.pl, whose JSON
-- API states the entry fee tiers, the registration deadline, the voivodeship and
-- the discipline of every race (checked 2026-12-14 on XXIV Maraton Komandosa,
-- 250-300 zł, registration until 2027-11-10). scraper_zmierzymyczas had none of
-- these columns, so the merge never saw them; the old site's /edit/ form fee
-- (2026-10-22, Statuetka - cykl biegów KB Harcownik) was dropped for the same
-- reason. Nullable additions only: existing rows and the old-site listing are
-- unaffected.
ALTER TABLE public.scraper_zmierzymyczas ADD COLUMN IF NOT EXISTS price_from numeric;
ALTER TABLE public.scraper_zmierzymyczas ADD COLUMN IF NOT EXISTS price_to numeric;
ALTER TABLE public.scraper_zmierzymyczas ADD COLUMN IF NOT EXISTS registration_deadline date;
ALTER TABLE public.scraper_zmierzymyczas ADD COLUMN IF NOT EXISTS voivodeship text;
ALTER TABLE public.scraper_zmierzymyczas ADD COLUMN IF NOT EXISTS event_types text[];
ALTER TABLE public.scraper_zmierzymyczas ADD COLUMN IF NOT EXISTS is_kids boolean DEFAULT false;

-- The table predates the 2026-08-27 scraper lockdown in the remote-schema dump;
-- restate it so this table can never be read or truncated with the publishable key.
ALTER TABLE public.scraper_zmierzymyczas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.scraper_zmierzymyczas FROM anon, authenticated;
