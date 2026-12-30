import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { guardRequest } from '../_shared/cors.js'
import { json } from '../_shared/registration/registrationRequest.js'
import { getSession } from '../_shared/session.js'
import { MARKETING_CONSENT_VERSION, marketingConsentFullText } from '../_shared/marketingConsentText.js'

// The logged-in person's consent to marketing e-mails (marketing_consents). POST JSON, session required:
//   { action: 'state' }                                   → { data: { status } }
//   { action: 'decide', decision, source, textVersion }   → { data: { status } }, the resulting status
// status: none | granted | declined | withdrawn. The profile comes from the session and the filed text
// from the server, never from the body: the words shown at `source`. Granting any text version but the current one is 409. A refusal
// is never an error: „Nie, dziękuję” to an old text withdraws a consent given elsewhere and otherwise
// files nothing, because the person did not see the current text.

const DECISIONS = ['granted', 'declined', 'withdrawn']
// email_link and account_deleted are written only by the server.
const SOURCES = ['onboarding', 'registration', 'profile', 'settings']

Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, req)

  const admin = createClient(
    Deno.env.get('SUPABASE_URL'),
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } },
  )
  const session = await getSession(req, admin)
  if (!session) return json({ error: 'Zaloguj się, aby kontynuować.' }, 401, req)

  const body = await req.json().catch(() => null)

  if (body?.action === 'state') {
    const { data, error } = await admin.from('marketing_consents')
      .select('decision').eq('profile_id', session.userId).order('id', { ascending: false }).limit(1).maybeSingle()
    if (error) {
      console.error('marketing-consent: state failed:', error.message)
      return json({ error: 'Nie udało się odczytać zgody. Spróbuj ponownie za chwilę.' }, 500, req)
    }
    return json({ data: { status: data?.decision ?? 'none' } }, 200, req)
  }

  if (body?.action !== 'decide' || !DECISIONS.includes(body.decision) || !SOURCES.includes(body.source)) {
    return json({ error: 'Nieprawidłowe żądanie.' }, 400, req)
  }
  const currentText = body.textVersion === MARKETING_CONSENT_VERSION
  if (body.decision === 'granted' && !currentText) {
    return json({ error: 'Treść zgody się zmieniła. Odśwież stronę i spróbuj ponownie.' }, 409, req)
  }

  const { data: status, error } = await admin.rpc('record_marketing_consent', {
    p_profile_id: session.userId,
    p_decision: body.decision === 'declined' && !currentText ? 'withdrawn' : body.decision,
    p_text_version: MARKETING_CONSENT_VERSION,
    p_text: marketingConsentFullText(body.source),
    p_source: body.source,
  })
  if (error) {
    console.error('marketing-consent: record failed:', error.message)
    return json({ error: 'Nie udało się zapisać zgody. Spróbuj ponownie za chwilę.' }, 500, req)
  }
  return json({ data: { status } }, 200, req)
})
