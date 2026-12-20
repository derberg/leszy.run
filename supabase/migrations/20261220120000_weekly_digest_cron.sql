-- The weekly digest of watched races moves off the operator's Mac into Supabase.
--
-- It ran as backend/scripts/run-weekly-digest.js from the scheduler container (node-cron, Monday
-- 09:00 Warsaw). The Mac sleeps, and node-cron never runs a trigger it slept through: from
-- 2026-07-20 to 2026-12-14 the trigger fired on 9 of 22 Mondays, six of those runs failed, and no
-- digest was ever sent (profiles.digest_sent_at null on every row on 2026-12-20).
--
--   pg_cron `weekly-digest` (Monday 08:00 to 11:00 UTC, hourly: from 09:00 in Warsaw in winter,
--   10:00 in summer). The later calls finish a run that hit its time budget or failed; a person
--   mailed by an earlier call is skipped (six days between digests)
--   → pg_net POST to the weekly-digest edge function. It reuses the registration-jobs Vault
--   secrets: the URL is registration_jobs_url with the function name replaced, the header is
--   x-jobs-secret = registration_jobs_secret (REGISTRATION_JOBS_SECRET in the function). So the
--   operator sets nothing new. supabase/seed.sql deactivates the job on a local or CI stack.
--
-- A finished run stamps registration_job_heartbeats ('weekly-digest'). interval_seconds is half a
-- week, so the watchdog (stale after 3 × interval: 10.5 days) e-mails the operator once a Monday
-- run is missed, not three weeks later. last_ok_at starts at the deploy.
INSERT INTO public.registration_job_heartbeats (job, interval_seconds)
VALUES ('weekly-digest', 302400)
ON CONFLICT (job) DO NOTHING;

-- net.http_post only queues the request; the outcome is in net._http_response, and the heartbeat
-- tells the watchdog whether the function finished.
SELECT cron.schedule('weekly-digest', '0 8-11 * * 1', $$SELECT net.http_post(
  url := replace(
    (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'registration_jobs_url'),
    '/registration-jobs', '/weekly-digest'),
  headers := jsonb_build_object(
    'Content-Type', 'application/json',
    'x-jobs-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'registration_jobs_secret')),
  body := '{"caller":"pg_cron"}'::jsonb,
  timeout_milliseconds := 60000
)$$);

-- The digest is on for everyone (owner decision 2026-12-20). It reports only on races the person
-- stars, so it is part of the following feature they use (Art. 6(1)(b) GDPR; the privacy policy
-- says so, and that a digest switched off before is switched on again, from POLICY_VERSION 2026-12-20), with a one-click unsubscribe in every e-mail and
-- in its List-Unsubscribe headers (_shared/digestUnsubscribe.js, the digest-unsubscribe function).
-- Until now it was opt-in and off by default: 1 of 217 profiles had it on, and no digest had ever
-- been sent. An off switch cannot be told apart from the default, so every profile is switched on.
ALTER TABLE public.profiles ALTER COLUMN weekly_digest SET DEFAULT true;
UPDATE public.profiles SET weekly_digest = true WHERE weekly_digest = false AND deleted_at IS NULL;
