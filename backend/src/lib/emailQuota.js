// The SendGrid account's sending quota for the current cycle, for the admin
// "Statystyki" page. GET /v3/user/credits answers e.g.
// { total: 500000, used: 2570, remain: 497430, last_reset: '2026-11-01',
//   next_reset: '2026-12-01', reset_frequency: 'monthly', overage: 0 }.
// It counts every e-mail the account sends: the edge functions' and the
// scheduler's alike.

const CREDITS_URL = 'https://api.sendgrid.com/v3/user/credits'

/**
 * @param {{ apiKey?: string, fetchImpl?: typeof fetch }} opts
 * @returns {Promise<null | { total: number, used: number, remain: number,
 *   overage: number, lastReset: string, nextReset: string, resetFrequency: string }>}
 *   null when no API key is configured
 */
export async function fetchEmailQuota({ apiKey = process.env.SENDGRID_API_KEY, fetchImpl = fetch } = {}) {
  if (!apiKey) return null
  const res = await fetchImpl(CREDITS_URL, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`SendGrid credits: HTTP ${res.status}`)
  const c = await res.json()
  return {
    total: c.total ?? 0,
    used: c.used ?? 0,
    remain: c.remain ?? 0,
    overage: c.overage ?? 0,
    lastReset: c.last_reset ?? null,
    nextReset: c.next_reset ?? null,
    resetFrequency: c.reset_frequency ?? null,
  }
}
