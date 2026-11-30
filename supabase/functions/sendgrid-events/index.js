import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { guardRequest } from '../_shared/cors.js'
import { eventRows, verifySendGridSignature } from '../_shared/sendgridEvents.js'

// SendGrid's Event Webhook (spec docs/superpowers/specs/2026-11-30-email-delivery-issues-design.md §2).
//
// SendGrid POSTs a JSON array of events with no Origin, so guardRequest lets it through.
// Authenticity is the signature alone: ECDSA over the timestamp header + the raw body, checked
// against the function secret SENDGRID_WEBHOOK_PUBLIC_KEY (operator setup: the release runbook).
//
//   503  no public key configured (logged); SendGrid retries, so nothing is lost while it is set
//   403  no signature, a wrong one, or a timestamp more than 10 minutes off
//   200  { stored } once the batch is decided: LESZY.RUN's registration mail is stored, every other
//        event (zatyrani.pl mail, opens, a malformed or unknown event) is dropped. A 2xx is the only
//        thing that stops SendGrid retrying, so a bad event never answers anything else
//   500  a database error: SendGrid retries the batch, and the unique (sg_event_id, registration_id)
//        makes the retry store nothing twice
//
// A registration named in the tags that no longer exists (deleted with its account data) is
// skipped, so one stale id never fails the batch forever. Nothing here logs the body or an address.
const MAX_BODY = 5 * 1024 * 1024
const JSON_HEADERS = { 'Content-Type': 'application/json' }
const reply = (body, status) => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS })
const ID_CHUNK = 200

Deno.serve(async (req) => {
  const guarded = guardRequest(req)
  if (guarded) return guarded
  if (req.method !== 'POST') return reply({ error: 'Method not allowed' }, 405)

  const publicKey = Deno.env.get('SENDGRID_WEBHOOK_PUBLIC_KEY')
  if (!publicKey) {
    console.error('sendgrid-events: SENDGRID_WEBHOOK_PUBLIC_KEY is not set')
    return reply({ error: 'not_configured' }, 503)
  }

  const declared = Number(req.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_BODY) return reply({ error: 'too_large' }, 413)
  const raw = await req.text()
  if (raw.length > MAX_BODY) return reply({ error: 'too_large' }, 413)

  const ok = await verifySendGridSignature({
    publicKeyB64: publicKey,
    signatureB64: req.headers.get('X-Twilio-Email-Event-Webhook-Signature'),
    timestamp: req.headers.get('X-Twilio-Email-Event-Webhook-Timestamp'),
    rawBody: raw,
  })
  if (!ok) return reply({ error: 'forbidden' }, 403)

  let events
  try {
    events = JSON.parse(raw)
  } catch {
    return reply({ stored: 0 }, 200)
  }
  let rows = await eventRows(events)
  if (!rows.length) return reply({ stored: 0 }, 200)

  const admin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } })
  try {
    const ids = [...new Set(rows.map((r) => r.registration_id))]
    const known = new Set()
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
      const { data, error } = await admin.from('registrations').select('id').in('id', ids.slice(i, i + ID_CHUNK))
      if (error) throw error
      for (const r of data ?? []) known.add(r.id)
    }
    rows = rows.filter((r) => known.has(r.registration_id))
    if (!rows.length) return reply({ stored: 0 }, 200)
    const { data, error } = await admin.from('email_delivery_events')
      .upsert(rows, { onConflict: 'sg_event_id,registration_id', ignoreDuplicates: true })
      .select('id')
    if (error) throw error
    return reply({ stored: data?.length ?? 0 }, 200)
  } catch (err) {
    console.error('sendgrid-events: database error', err?.code ?? '', err?.message ?? err)
    return reply({ error: 'database' }, 500)
  }
})
