// SendGrid's suppression lists (spec docs/superpowers/specs/2026-11-30-email-delivery-issues-design.md §5).
// SendGrid drops every mail to an address on its bounce or invalid list. When an organizer corrects a
// mistyped address, the NEW address may sit on one of them (a typo made once before, an earlier
// bounce), and the re-send would be dropped again: both entries are deleted first.
//
// Best effort: a 404 means the address was not listed; any other answer or a network failure is
// logged WITHOUT the address and never thrown, because the edit has already been saved. No-op on
// the local test stack (EMAIL_CAPTURE_URL) and without SENDGRID_API_KEY.

const SUPPRESSION_LISTS = ['bounces', 'invalid_emails']
const TIMEOUT_MS = 10_000

const env = (name) => globalThis.Deno?.env?.get(name) ?? ''

/**
 * @param {string} address
 * @param {{ fetchFn?: typeof fetch, apiKey?: string, captureUrl?: string }} [options]
 * @returns {Promise<void>}
 */
export async function clearSuppressions(address, { fetchFn = fetch, apiKey = env('SENDGRID_API_KEY'), captureUrl = env('EMAIL_CAPTURE_URL') } = {}) {
  if (!apiKey || captureUrl) return
  const email = String(address ?? '').trim().toLowerCase()
  if (!email) return
  await Promise.all(SUPPRESSION_LISTS.map(async (list) => {
    try {
      const res = await fetchFn(`https://api.sendgrid.com/v3/suppression/${list}/${encodeURIComponent(email)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (!res.ok && res.status !== 404) console.error(`SendGrid suppression ${list} not cleared: HTTP ${res.status}`)
    } catch (err) {
      // Never err.message: a network failure's TypeError quotes the request URL, which holds the address.
      console.error(`SendGrid suppression ${list} not cleared:`, err?.name === 'TimeoutError' ? `no answer in ${TIMEOUT_MS} ms` : String(err?.name ?? 'Error'))
    }
  }))
}
