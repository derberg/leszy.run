// supabase/functions/log-consent/index.js
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { getCorsHeaders, guardRequest } from '../_shared/cors.js'
import { getSession } from '../_shared/session.js'
import { clientIp } from '../_shared/clientIp.js'

const VALID_DECISIONS = ['accepted', 'rejected', 'withdrawn']
// terms = the regulamin and privacy policy at first login, cookies = the cookie banner.
const VALID_KINDS = ['terms', 'cookies']

function json(body, status, req, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json', ...extraHeaders },
  })
}

Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard

  if (req.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405, req)
  }

  const supabaseAdmin = createClient(
    Deno.env.get('SUPABASE_URL'),
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } }
  )

  const session = await getSession(req, supabaseAdmin)
  if (!session) {
    return json({ error: 'Unauthorized' }, 401, req)
  }

  let body
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Invalid JSON' }, 400, req)
  }

  const { decision, policyVersion } = body
  const kind = body.kind ?? null // a tab opened before the kind existed sends none

  if (!decision || !VALID_DECISIONS.includes(decision)) {
    return json({ error: 'Invalid decision. Must be one of: accepted, rejected, withdrawn' }, 400, req)
  }

  if (!policyVersion || typeof policyVersion !== 'string' || policyVersion.trim() === '') {
    return json({ error: 'policyVersion is required and must be a non-empty string' }, 400, req)
  }

  if (kind !== null && !VALID_KINDS.includes(kind)) {
    return json({ error: 'Invalid kind. Must be one of: terms, cookies' }, 400, req)
  }

  const ipInet = await clientIp(req)

  const userAgent = req.headers.get('user-agent') ?? null

  const { error } = await supabaseAdmin
    .from('consent_log')
    .insert({
      user_id: session.userId,
      decision,
      kind,
      policy_version: policyVersion,
      ip_inet: ipInet,
      user_agent: userAgent,
    })

  if (error) {
    console.error('consent_log insert error:', error)
    return json({ error: 'Failed to log consent' }, 500, req)
  }

  return json({ logged: true }, 200, req)
})
