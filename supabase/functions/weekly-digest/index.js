import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { guardRequest } from '../_shared/cors.js'
import { sameSecret } from '../_shared/sameSecret.js'
import { sendEmail } from '../_shared/email.js'
import { json, NOT_FOUND } from '../_shared/registration/registrationRequest.js'
import { DIGEST_JOB, runWeeklyDigest } from '../_shared/weeklyDigest.js'

// The weekly digest of watched races. pg_cron POSTs here every Monday through pg_net (job
// `weekly-digest`, migration 20261220120000_weekly_digest_cron.sql) with the header
// x-jobs-secret = REGISTRATION_JOBS_SECRET, the secret the registration-jobs call already uses, so
// production needs no new secret. Anything else gets 404, as if the function did not exist (also
// when the secret is not configured). Body { dryRun: true } builds the digests and sends nothing.
// What a run does: _shared/weeklyDigest.js.
// → 200 { ok: true, subscribers, sent, failed, unknown, skipped, deferred, wouldSend? }; 500 when the data could not be read.
// A finished run that was not a dry run stamps registration_job_heartbeats ('weekly-digest'), so
// the registration watchdog e-mails the operator when the Monday run stops.

Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard

  const secret = Deno.env.get('REGISTRATION_JOBS_SECRET')
  if (!secret) console.error('weekly-digest: REGISTRATION_JOBS_SECRET is not set')
  if (!secret || req.method !== 'POST' || !(await sameSecret(req.headers.get('x-jobs-secret') ?? '', secret))) {
    return json(NOT_FOUND, 404, req)
  }

  let body = {}
  try { body = await req.json() } catch { /* cron sends a body; none means a real run */ }
  const dryRun = body?.dryRun === true

  const admin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } })
  try {
    const siteUrl = (Deno.env.get('PUBLIC_SITE_URL') || 'https://www.leszy.run').replace(/\/+$/, '')
    const result = await runWeeklyDigest(admin, { send: sendEmail, siteUrl, dryRun, signingKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') })
    if (!dryRun) {
      const { error: beatErr } = await admin.rpc('registration_job_heartbeat', { p_job: DIGEST_JOB })
      if (beatErr) console.error('weekly-digest: heartbeat not stamped:', beatErr.message)
    }
    console.log('weekly-digest:', JSON.stringify(result))
    return json({ ok: true, ...result }, 200, req)
  } catch (err) {
    console.error('weekly-digest error:', err?.message)
    return json({ ok: false, error: 'Internal server error' }, 500, req)
  }
})
