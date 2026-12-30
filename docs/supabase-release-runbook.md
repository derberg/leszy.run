# Supabase release runbook

How Supabase schema and edge functions ship to production, and the one-time setup
that makes it work. Design: `docs/superpowers/specs/2026-07-16-supabase-ci-release-pipeline-design.md` (local and gitignored, not in the repository).

## What ships, and when

On every push to `main`, `.github/workflows/supabase-release.yml`:

1. Links the CLI to the project.
2. Runs `supabase db push`, which applies every migration in `supabase/migrations/` not yet applied on the remote.
3. Runs `supabase functions deploy`, which deploys every edge function (settings come from `supabase/config.toml`).
4. Runs a smoke check against the just-deployed functions: the public app's unit tests, `supabase/functions/tests/sweep.js` (removes test data left by interrupted runs) and the edge-function integration tests. The step is advisory (`continue-on-error: true`): a failure shows in its log but does not fail the release.

There is no approval gate. The control is branch, PR, review, merge. Vercel deploys the public app from the same push to `main`, so the public app and Supabase ship together.

## One-time bootstrap (operator, local)

This was done once, in July 2026: the baseline it produced is
`supabase/migrations/20260717053838_remote_schema.sql`. The steps are kept as the record of how
the migration history was reconciled with production. They need credentials the CI and agent
sessions do not hold, so the operator ran them locally.

### 1. Authenticate and link

```bash
# from repo root
supabase login                       # or: export SUPABASE_ACCESS_TOKEN=<token>
supabase link --project-ref kojoxazlnxncrpxmnxiq
```

### 2. Create the baseline migration from the current prod schema

The schema had been built ad hoc with MCP `apply_migration`, so there were no migration
files. The current prod schema was snapshotted into a baseline migration:

```bash
supabase db pull                     # writes supabase/migrations/<ts>_remote_schema.sql
```

### 3. Verify that local history matches remote

```bash
supabase migration list
```

The `Local` and `Remote` columns should line up. If the `Remote` column shows
versions (from the old ad hoc `apply_migration` calls) that have no local file,
mark them as already applied so `db push` does not try to run them again:

```bash
supabase migration repair --status applied <version>   # repeat per orphan version
```

### 4. Confirm that `db push` is a no-op

The bootstrap is done when nothing is pending:

```bash
supabase db push
# expected: "Remote database is up to date." (no migrations applied)
```

If `db push` tries to apply DDL that already exists, stop: the history is not
reconciled yet. Do not go on until `db push` is a clean no-op.

### 5. Commit the baseline

```bash
git add supabase/config.toml supabase/migrations
git commit -m "chore(supabase): baseline migration from current prod schema"
```

> `supabase db pull` may append extra sections to `supabase/config.toml`.
> Keep the `[functions.*]` blocks already committed there. Their
> `verify_jwt = false` and `entrypoint` settings are required for every function. Merge,
> don't overwrite.

## GitHub secrets (operator)

Add under **Settings → Secrets and variables → Actions → Repository secrets**:

| Secret | Value | Used by |
|---|---|---|
| `SUPABASE_ACCESS_TOKEN` | Supabase personal/CI access token | link, db push, functions deploy |
| `SUPABASE_DB_PASSWORD` | Database password | link, db push |
| `SUPABASE_PROJECT_REF` | `kojoxazlnxncrpxmnxiq` | link, functions deploy |
| `VITE_SUPABASE_URL` | Project URL | smoke tests |
| `SUPABASE_SERVICE_ROLE_KEY` | Service-role key | smoke tests |

## Registration jobs: secrets and the check (operator, once)

The `registration-jobs` pg_cron job (`20261030125000_registration_jobs_cron.sql`) POSTs to the
`registration-jobs` edge function every 15 minutes through pg_net. The function sends payment
reminders, „Zgłoszenie wygasło” notices, lost confirmations, refund e-mails, consent requests and
agreement notices, retries refunds, checks orders at dpay, and e-mails the operator alert digest.
The full list of steps is at the top of `supabase/functions/_shared/registration/jobsRun.js`.
The other three jobs (`registration-expire-orders`, `registration-release-orphan-orders`,
`registration-purge-expired`) are SQL only and need nothing below.

### 1. Function secrets

`PIPELINE_ALERT_EMAIL` and `REGISTRATION_JOBS_SECRET` are needed from the
day of merge: without the first the function answers 503, without the second 404, and the
watchdog then alerts once that `registration-jobs` stopped. The `DPAY_*` values are needed only once paid registration is
switched on (P3-R16). Until they are set, a run skips the three steps that call dpay (refund
retries, the dpay check of expiring orders, and the check for refunds made in the dpay panel),
reports them as `"skipped": {"refund_retries": "dpay_not_configured", …}`
with no alert, does everything else and stamps its heartbeat.

| Secret | Value |
|---|---|
| `DPAY_SERVICE`, `DPAY_SECRET` | the dpay service name and secret |
| `DPAY_API_BASE`, `DPAY_PANEL_BASE` | the dpay API and panel base URLs |
| `DPAY_IPN_URL` | `https://kojoxazlnxncrpxmnxiq.supabase.co/functions/v1/dpay-ipn` |
| `PUBLIC_SITE_URL` | `https://www.leszy.run` |
| `PIPELINE_ALERT_EMAIL` | the operator address for alerts |
| `REGISTRATION_JOBS_SECRET` | a random value of 32+ characters; the same value goes into Vault below |

```bash
supabase secrets set REGISTRATION_JOBS_SECRET='<random>' PIPELINE_ALERT_EMAIL='<operator>' \
  PUBLIC_SITE_URL='https://www.leszy.run' --project-ref kojoxazlnxncrpxmnxiq
```

### 2. Vault

The names must be exactly these, because the cron command reads them by name.
`vault.create_secret` refuses a name that already exists, so run this once, and use step 4 to
change a value later.

```sql
-- Supabase SQL editor (production)
SELECT vault.create_secret('https://kojoxazlnxncrpxmnxiq.supabase.co/functions/v1/registration-jobs', 'registration_jobs_url');
SELECT vault.create_secret('<the REGISTRATION_JOBS_SECRET value>', 'registration_jobs_secret');
```

### 3. Check the HTTP outcome, not only the cron run

`cron.job_run_details` says `succeeded`
even when the function answered 404 (wrong secret) or 503 (a function secret missing), because
`net.http_post` only queues the request. After the next quarter hour, read the answer pg_net
stored. pg_net keeps responses about 6 hours, and other callers share the table, so filter on the
body:

```sql
SELECT jobname, schedule, active FROM cron.job WHERE jobname LIKE 'registration-%';  -- 5 rows (with registration-watchdog), every one active = true
SELECT job, interval_seconds, last_ok_at FROM registration_job_heartbeats ORDER BY job;  -- each last_ok_at within 3 intervals
SELECT created, status_code, left(content, 300)
  FROM net._http_response
 WHERE content LIKE '{"data":{"checked"%' OR status_code IS DISTINCT FROM 200
 ORDER BY created DESC LIMIT 5;
```

In production all five registration jobs (with `registration-watchdog`, next section) must be `active = true`. `supabase/seed.sql` deactivates every
`registration-*` job, but the seed only runs on a local or CI stack (`supabase start` on a fresh stack, or `supabase db reset`). A
production job that reads `false` was switched off by hand, and then nothing expires or gets sent.

`purge-host-team-names` (`20261121110000_host_teams.sql`, daily 01:40 UTC, SQL only) replaces the name of a
team made on a timing host (`host_teams`) 30 days after the race. The seed deactivates it on a local or CI
stack too. In production it must be `active = true`:

```sql
SELECT jobname, schedule, active FROM cron.job WHERE jobname = 'purge-host-team-names';  -- 1 row, '40 1 * * *', active = true
```

Expect `status_code = 200` with a body starting `{"data":{"checked"`. Before dpay is configured
the body also carries `"skipped"` for the three dpay steps, which is expected. A NULL `status_code` (with
`timed_out` or `error_msg` set) is a failure too: pg_net could not reach the function or gave up. A 404 means the two
secret values differ, and a 503 means a function secret is missing (the function logs which one).

### Heartbeats and the watchdog

Every finished run stamps `registration_job_heartbeats.last_ok_at`
(the three SQL jobs in their cron command, `registration-jobs` at the end of the function). The
watchdog runs in Supabase (P3-R18) and is set up in the next section.

### Pruning `cron.job_run_details`

The five registration jobs add about 700 rows a day to `cron.job_run_details`, and Supabase
does not prune the table. Once a quarter, or when it gets large:

```sql
DELETE FROM cron.job_run_details WHERE end_time < now() - interval '7 days';
```

### 4. Rotation

Set the function secret first, then Vault. Runs between the two steps answer
404 and do nothing, and the next run after both are set catches up. The same secret also
authorizes the `weekly-digest` call (Weekly digest, below).

```bash
supabase secrets set REGISTRATION_JOBS_SECRET='<new>' --project-ref kojoxazlnxncrpxmnxiq
```

```sql
SELECT vault.update_secret((SELECT id FROM vault.secrets WHERE name = 'registration_jobs_secret'), '<new>');
```

## Registration watchdog: secrets and the check (operator, once)

The `registration-watchdog` pg_cron job (`20261030180000_registration_watchdog.sql`) POSTs to the
`registration-watchdog` edge function every hour (minute 17, UTC) through pg_net. The function reads
`registration_job_heartbeats` and e-mails `PIPELINE_ALERT_EMAIL` through SendGrid:

- `[ALERT] LeszyRun registration jobs stopped` once when a job's `last_ok_at` is older than
  3 × `interval_seconds` (one e-mail per outage, bookkept in `alerted_at`);
- `[OK] LeszyRun registration jobs running again` once when it is fresh again;
- `[ALERT] LeszyRun registration watchdog failing` when the watchdog itself cannot check (the
  heartbeats unreadable, no heartbeat rows, any internal error), at most once per error kind and
  UTC hour (`operator_alerts.dedupe_key` `watchdog_error:<kind>:<hour>`, stored already e-mailed so
  the digest skips it). It then answers 500. If even that row cannot be written, it mails anyway.

It needs no dpay settings, and it keeps working while the `DPAY_*` secrets are missing,
because the jobs still run and stamp their heartbeats then (P3-R16). A mail that could not be sent
is retried the next hour, and the function answers 502.

The watchdog has its own heartbeat row, `registration-watchdog`, stamped only when pg_cron calls it.
pg_cron cannot report that pg_cron or pg_net stopped, so a GitHub Actions workflow
(`.github/workflows/registration-watchdog.yml`, daily at 05:23 UTC, also runnable by hand) calls the
function from outside. The run fails when the function does not answer 200, or when that row is
older than 3 hours. GitHub then e-mails the repository owner. The workflow is skipped, not failed,
until its variable is set.

### 1. Function secrets

Besides `PIPELINE_ALERT_EMAIL` (set above) and `SENDGRID_API_KEY` /
`SENDGRID_FROM_EMAIL` (which the login e-mails already use):

| Secret | Value |
|---|---|
| `REGISTRATION_WATCHDOG_SECRET` | a random value of 32+ characters, different from `REGISTRATION_JOBS_SECRET`; the same value goes into Vault and into GitHub below |

```bash
supabase secrets set REGISTRATION_WATCHDOG_SECRET='<random>' --project-ref kojoxazlnxncrpxmnxiq
```

### 2. Vault

The names must be exactly these. Run this once:

```sql
-- Supabase SQL editor (production)
SELECT vault.create_secret('https://kojoxazlnxncrpxmnxiq.supabase.co/functions/v1/registration-watchdog', 'registration_watchdog_url');
SELECT vault.create_secret('<the REGISTRATION_WATCHDOG_SECRET value>', 'registration_watchdog_secret');
```

### 3. GitHub

In the repository settings, under **Secrets and variables → Actions**:

| Kind | Name | Value |
|---|---|---|
| Repository secret | `REGISTRATION_WATCHDOG_SECRET` | the same value as the function secret |
| Repository variable | `REGISTRATION_WATCHDOG_URL` | `https://kojoxazlnxncrpxmnxiq.supabase.co/functions/v1/registration-watchdog` |

Then run the workflow once by hand (**Actions → Registration watchdog backstop → Run workflow**) after
the next minute 17 has passed. It prints the answer and the age of the watchdog's own heartbeat.

### 4. Check in production

```sql
SELECT jobname, schedule, active FROM cron.job WHERE jobname = 'registration-watchdog';  -- 1 row, '17 * * * *', active = true
SELECT job, last_ok_at, alerted_at FROM registration_job_heartbeats WHERE job = 'registration-watchdog';  -- last_ok_at under an hour old
SELECT created, status_code, left(content, 300)
  FROM net._http_response
 WHERE content LIKE '{"ok":%' OR status_code IS DISTINCT FROM 200
 ORDER BY created DESC LIMIT 5;  -- 200, {"ok":true,"stale":[],…}
```

`supabase/seed.sql` deactivates the job on a local or CI stack only. A 404 in
`net._http_response` means the Vault secret and the function secret differ; a 503 means
`PIPELINE_ALERT_EMAIL` is missing.

### 5. Rotation

Set the function secret, then Vault, then the GitHub secret. A call between the
steps answers 404: the hourly one is missed, and a GitHub run in that window fails.

```bash
supabase secrets set REGISTRATION_WATCHDOG_SECRET='<new>' --project-ref kojoxazlnxncrpxmnxiq
```

```sql
SELECT vault.update_secret((SELECT id FROM vault.secrets WHERE name = 'registration_watchdog_secret'), '<new>');
```

## Weekly digest of watched races

The `weekly-digest` pg_cron job (`20261221090000_weekly_digest_cron.sql`) POSTs to the
`weekly-digest` edge function every Monday at 08:00, 09:00, 10:00 and 11:00 UTC through pg_net (a later call finishes a run that ran out of time or failed; nobody is mailed twice within six days). The function mails every
profile with `weekly_digest = true` what happened on the races they star (registration opened,
registration closing within 7 days) since their last digest, at most 30 days back
(`supabase/functions/_shared/weeklyDigest.js`). It needs nothing new from the operator: it reuses
`registration_jobs_url` (with the function name replaced) and `registration_jobs_secret` from
Vault, and `REGISTRATION_JOBS_SECRET` in the function. A finished run stamps the `weekly-digest`
heartbeat, so the registration watchdog alerts when a Monday run is missed (stale after 10.5 days).
It ran on the operator's Mac in the scheduler container until 2026-12 and never sent a digest.
Since 2026-12-20 the digest is on for every profile (`weekly_digest` default true; the privacy
policy bases it on Art. 6(1)(b)). Every e-mail carries a one-click unsubscribe: the link opens
`/wypisz-podsumowanie`, and the `List-Unsubscribe` header points mail clients at
`/edge/digest-unsubscribe`. Both carry the profile id and an HMAC of it keyed on
`SUPABASE_SERVICE_ROLE_KEY` (`_shared/digestUnsubscribe.js`), so rotating that key breaks the
links already sent; the switch in Profil → Ustawienia keeps working.

Marketing e-mails (none is sent yet) use the same key for their withdrawal links,
`/wypisz-marketing` and `/edge/marketing-unsubscribe` (`_shared/marketingUnsubscribe.js`), so a rotation
breaks those too. A person can then withdraw only in Profil → Ustawienia, while the link in a message
already sent is one of the two ways the consent text promises: plan the rotation with that in mind.

### Check

```sql
SELECT jobname, schedule, active FROM cron.job WHERE jobname = 'weekly-digest';  -- '0 8-11 * * 1', active = true
SELECT job, last_ok_at FROM registration_job_heartbeats WHERE job = 'weekly-digest';  -- under 8 days old after a Monday
```

A dry run builds the digests and sends nothing:

```bash
curl -sS -X POST https://kojoxazlnxncrpxmnxiq.supabase.co/functions/v1/weekly-digest \
  -H "x-jobs-secret: $REGISTRATION_JOBS_SECRET" -H 'Content-Type: application/json' -d '{"dryRun":true}'
```

## SendGrid delivery events: webhook and secret (operator, once)

The `sendgrid-events` edge function receives SendGrid's Event Webhook and stores what happened to
each registration e-mail in `email_delivery_events`. The organizer's Zgłoszenia panel reads it to show
bounced, blocked and dropped mail. Only mail tagged `app = leszyrun` with a registration id is kept.
The function answers 200 and drops everything else: mail from zatyrani.pl on the same SendGrid
account, and the open, click, `processed` and `deferred` events. The function stores no address, only its SHA-256.

The account allows 2 event webhooks and had none on 2026-11-30, so this one takes a free slot.

### 1. SendGrid

Go to **Settings → Mail Settings → Event Webhook → Create new webhook**:

- Post URL: `https://kojoxazlnxncrpxmnxiq.supabase.co/functions/v1/sendgrid-events`
- Actions to be posted: **Delivered**, **Bounced** (bounce and blocked) and **Dropped** only. The
  function ignores the others, but posting them costs requests for nothing.
- Signature verification: on. Save, then copy the verification key that SendGrid shows, a base64
  string starting `MFkw…`.
- OAuth: off. The signature is the only authentication.

### 2. Function secret

Set the public key from step 1, as one line:

```bash
supabase secrets set SENDGRID_WEBHOOK_PUBLIC_KEY='MFkw…' --project-ref kojoxazlnxncrpxmnxiq
```

Until the secret is set the function answers 503 and logs `SENDGRID_WEBHOOK_PUBLIC_KEY is not set`.
SendGrid retries a non-2xx answer for up to 24 hours, but the function refuses (403) any post whose
signed timestamp is more than 10 minutes off its clock. So if it answers 503 or another 5xx for longer
than that, SendGrid's retries may be refused and those events are lost: the panel then shows
nothing for the mail they were about.

### 3. Check

Use „Test Your Integration” on the webhook page. SendGrid's test events carry no
`app` tag, so the function answers 200 `{"stored":0}`. A 403 means the secret is not the key that
webhook signs with. Then register on a test event and check the row:

```sql
SELECT kind, to_role, outcome, occurred_at FROM email_delivery_events ORDER BY created_at DESC LIMIT 5;
```

The function answers:

- 403 for a missing or wrong signature, and for a timestamp more than 10 minutes off;
- 200 `{ stored }` once the batch is decided. Duplicate events are stored once (unique
  `sg_event_id` + registration), and a registration that no longer exists is skipped;
- 500 on a database error, which SendGrid retries.

### 4. Rotation

Turning signature verification off and on again in SendGrid issues a new key. Set it
as the function secret straight away. Events signed in between answer 403 and are retried.

### 5. After a release that touches `sendgrid-events` or the delivery tables

Do this once after the first such release too. The webhook must still be enabled in SendGrid, and the function must answer 200, not 403 or
503 (**Edge Functions → `sendgrid-events` → Logs**). On a day with registration mail, rows keep arriving:

```sql
SELECT outcome, count(*), max(created_at) FROM email_delivery_events
 WHERE created_at > now() - interval '1 day' GROUP BY outcome;  -- delivered rows at least
```

No row while mail went out means the webhook is off, posts elsewhere, or the secret is wrong.

## Day-to-day: making a schema change

1. Create a migration file with `supabase migration new <name>`, then edit the generated
   `supabase/migrations/<ts>_<name>.sql`.
2. Commit it on your feature branch and open a PR.
3. On merge to `main`, the workflow applies it with `db push`.

Do not use MCP `apply_migration` for production DDL: schema changes go through
committed migrations and this pipeline. The Fastify backend's local Postgres and Drizzle
migrations are a separate flow.

## Day-to-day: adding an edge function

1. Add `supabase/functions/<name>/index.js`.
2. Add a block to `supabase/config.toml` with `verify_jwt = false` and
   `entrypoint = "./functions/<name>/index.js"`. The note at the top of that file explains why:
   without the block, the deploy enables gateway JWT checks and looks for `index.ts`.
3. Commit. The merge deploys it.

## Rollback

- A function: redeploy the previous version (functions are versioned in Supabase).
  Revert the commit and let the pipeline redeploy, or deploy the prior source by hand.
- A migration: migrations are forward-only, so write a new migration that undoes the change.
  `db push` has no rollback.

## Known risks (accepted)

- There is no gate and only one prod project, so a bad migration reaches prod on merge. The
  mitigations are PR review, forward-only migrations and the workflow's `concurrency` group,
  which runs one release at a time.
- The smoke check runs after the deploy. A failed smoke test cannot undo the deploy, and because the
  step is advisory it does not turn the run red either: read the step's log after a release that
  touches edge functions.
- When the workflow cannot run, the manual `supabase db push` and `supabase functions deploy`
  commands are the fallback.
