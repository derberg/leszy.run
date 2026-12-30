import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { guardRequest } from '../_shared/cors.js'
import { json } from '../_shared/registration/registrationRequest.js'
import { marketingUnsubscribeValid } from '../_shared/marketingUnsubscribe.js'
import { MARKETING_CONSENT_VERSION, marketingConsentFullText } from '../_shared/marketingConsentText.js'

// Withdraws one person's marketing e-mail consent, no login needed (_shared/marketingUnsubscribe.js).
// Two callers, as in digest-unsubscribe:
//   - the page /wypisz-marketing, which the e-mail links to: POST JSON { u, t };
//   - a mail client's one-click button (List-Unsubscribe-Post, RFC 8058): POST to
//     /edge/marketing-unsubscribe?u=…&t=… with the form body List-Unsubscribe=One-Click.
// u is the profile id, t its HMAC token. → 200 { ok: true } (also when there was no consent to withdraw,
// or the account is deleted); 400 { error } for a bad or missing token; 405 for anything but POST.

Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, req)

  const url = new URL(req.url)
  let u = url.searchParams.get('u')
  let t = url.searchParams.get('t')
  if (!u || !t) {
    try {
      const body = await req.json()
      u = body?.u
      t = body?.t
    } catch { /* a one-click POST carries a form body; u and t are in the address */ }
  }

  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!(await marketingUnsubscribeValid(u, t, key))) {
    return json({ error: 'Ten link do wypisania jest nieprawidłowy.' }, 400, req)
  }

  const admin = createClient(Deno.env.get('SUPABASE_URL'), key, { auth: { autoRefreshToken: false, persistSession: false } })
  const { error } = await admin.rpc('record_marketing_consent', {
    p_profile_id: u,
    p_decision: 'withdrawn',
    p_text_version: MARKETING_CONSENT_VERSION,
    p_text: marketingConsentFullText(),
    p_source: 'email_link',
  })
  // A deleted account gets no marketing e-mail, so its old link has nothing left to do.
  if (error && error.message !== 'profile_not_found') {
    console.error('marketing-unsubscribe: record failed:', error.message)
    return json({ error: 'Nie udało się wypisać. Spróbuj ponownie za chwilę.' }, 500, req)
  }
  return json({ ok: true }, 200, req)
})
