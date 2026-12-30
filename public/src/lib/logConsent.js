import { POLICY_VERSION } from './policyVersion.js'
import { FUNCTIONS_BASE } from './auth.js'

/**
 * Files a consent of the logged-in person in consent_log. Tried twice; a failure is only a warning in the
 * console, so nobody is held up by it. A visitor who is not logged in gets 401: nothing to file.
 * @param {'accepted'|'rejected'} decision
 * @param {'terms'|'cookies'} kind the regulamin and privacy policy, or the cookie banner
 */
export async function logConsentServerSide(decision, kind) {
  let failure
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(`${FUNCTIONS_BASE}/log-consent`, {
        method: 'POST',
        credentials: 'include',
        keepalive: true, // the person may leave the page right after the click
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, kind, policyVersion: POLICY_VERSION }),
      })
      if (res.ok || res.status === 401) return
      failure = `HTTP ${res.status}`
    } catch (err) {
      failure = err
    }
  }
  console.warn('[consent] server-side log failed:', failure)
}
