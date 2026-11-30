import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { fetchEmailQuota } from '../src/lib/emailQuota.js'

const ok = (body) => async () => ({ ok: true, status: 200, json: async () => body })

describe('fetchEmailQuota', () => {
  it('returns null without an API key and calls nothing', async () => {
    let called = false
    const q = await fetchEmailQuota({ apiKey: '', fetchImpl: async () => { called = true } })
    assert.equal(q, null)
    assert.equal(called, false)
  })

  it('maps SendGrid credits to the cycle figures', async () => {
    const q = await fetchEmailQuota({
      apiKey: 'k',
      fetchImpl: ok({ total: 500000, used: 2570, remain: 497430, overage: 0,
        last_reset: '2026-11-01', next_reset: '2026-12-01', reset_frequency: 'monthly', is_hard_limit: true }),
    })
    assert.deepEqual(q, { total: 500000, used: 2570, remain: 497430, overage: 0,
      lastReset: '2026-11-01', nextReset: '2026-12-01', resetFrequency: 'monthly' })
  })

  it('sends the key as a bearer token', async () => {
    let auth
    await fetchEmailQuota({ apiKey: 'secret', fetchImpl: async (_u, o) => { auth = o.headers.Authorization; return { ok: true, json: async () => ({}) } } })
    assert.equal(auth, 'Bearer secret')
  })

  it('throws on a refused request', async () => {
    await assert.rejects(
      fetchEmailQuota({ apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 403 }) }),
      /HTTP 403/,
    )
  })
})
