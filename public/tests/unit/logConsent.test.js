import { afterEach, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { logConsentServerSide } from '../../src/lib/logConsent.js'
import { POLICY_VERSION } from '../../src/lib/policyVersion.js'

let calls, warnings
/** The server's answers in turn: a status, or an Error for a dropped connection. */
function answers(...list) {
  mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) })
    const next = list.shift()
    if (next instanceof Error) throw next
    return new Response('{}', { status: next })
  })
}
beforeEach(() => {
  calls = []
  warnings = 0
  mock.method(console, 'warn', () => { warnings += 1 })
})
afterEach(() => mock.restoreAll())

test('sends the decision, its kind and the policy version, once', async () => {
  answers(200)
  await logConsentServerSide('rejected', 'cookies')
  assert.deepEqual(calls, [{ url: '/edge/log-consent', body: { decision: 'rejected', kind: 'cookies', policyVersion: POLICY_VERSION } }])
  assert.equal(warnings, 0)
})

test('a failure is retried once; it warns only when the retry fails too, and never throws', async () => {
  for (const [list, warned] of [
    [[500, 200], 0], [[new Error('offline'), 200], 0],
    [[500, 502], 1], [[new Error('offline'), new Error('offline')], 1], [[400, 500], 1],
  ]) {
    calls = []
    warnings = 0
    answers(...list)
    await logConsentServerSide('accepted', 'terms')
    assert.deepEqual([calls.length, warnings], [2, warned], String(list))
  }
})

test('401, a visitor who is not logged in, is neither retried nor reported', async () => {
  answers(401)
  await logConsentServerSide('accepted', 'cookies')
  assert.deepEqual([calls.length, warnings], [1, 0])
})
