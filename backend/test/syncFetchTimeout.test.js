import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchWithTimeout } from '../src/sync/supabase.js'

// A fetch that never answers until its signal aborts, like a request over a
// hotspot that silently drops packets.
const hanging = (_input, init) => new Promise((_resolve, reject) => {
  init.signal.addEventListener('abort', () => reject(init.signal.reason))
})

test('a request that hangs is aborted after the timeout', async () => {
  const f = fetchWithTimeout(hanging, 30)
  await assert.rejects(f('https://example.invalid/rest/v1/results', {}), { name: 'TimeoutError' })
})

test('a signal the caller passed still aborts the request', async () => {
  const f = fetchWithTimeout(hanging, 10_000)
  const ctrl = new AbortController()
  const pending = f('https://example.invalid/rest/v1/results', { signal: ctrl.signal })
  ctrl.abort(new Error('caller gave up'))
  await assert.rejects(pending, /caller gave up/)
})

test('an answer within the timeout passes through with the other options', async () => {
  let seen
  const f = fetchWithTimeout(async (input, init) => { seen = init; return { ok: true, input } }, 1_000)
  const res = await f('u', { method: 'POST', headers: { a: '1' } })
  assert.equal(res.input, 'u')
  assert.equal(seen.method, 'POST')
  assert.deepEqual(seen.headers, { a: '1' })
  assert.ok(seen.signal)
})
