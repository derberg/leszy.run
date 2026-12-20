-- Purge the Supabase copy of gate_crossings 90 days after the race.
--
-- The privacy policy (/polityka-prywatnosci, /privacy-policy) promises that raw gate
-- readings are deleted 90 days after the race. backend/scripts/purge-rfid-logs.js does
-- that on the scheduler host's local database only, but the sync worker also pushes
-- gate_crossings to Supabase, and nothing deleted that copy. Nothing in the public
-- app or the edge functions reads it, and configSync never pulls it back to a host.
--
-- Same rule as the local script: rows of race runs that are finished or cancelled
-- with finished_at more than 90 days ago. The results table is never touched.
-- gate_crossings is insert-only on the hosts and has no synced_at reset trigger, so
-- a host never pushes a purged row again.

CREATE OR REPLACE FUNCTION public.purge_gate_crossings()
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  n integer;
BEGIN
  DELETE FROM public.gate_crossings gc
  USING public.race_runs rr
  WHERE gc.race_run_id = rr.id
    AND rr.status IN ('finished', 'cancelled')
    AND rr.finished_at < now() - interval '90 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_gate_crossings() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_gate_crossings() TO service_role;

-- 01:50 UTC, after the other nightly purges (01:30, 01:40, 01:45).
-- cron.schedule replaces a job of the same name, so re-running this file leaves one job.
SELECT cron.schedule('purge-gate-crossings', '50 1 * * *', $$SELECT public.purge_gate_crossings()$$);
