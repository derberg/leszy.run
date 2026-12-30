import { test } from 'node:test'
import assert from 'node:assert/strict'
import { consentErrorMessage } from '../../src/lib/marketingConsent.js'

const OURS = 'Nie udało się zapisać zgody. Spróbuj ponownie za chwilę.'
const answered = (status, message) => Object.assign(new Error(message), { status })

test('the marketing-consent function\'s own answers are shown', () => {
  for (const [status, message] of [
    [401, 'Zaloguj się, aby kontynuować.'],
    [400, 'Nieprawidłowe żądanie.'],
    [409, 'Treść zgody się zmieniła. Odśwież stronę i spróbuj ponownie.'],
  ]) assert.equal(consentErrorMessage(answered(status, message)), message)
})

test('anything else is the Polish fallback: a gateway\'s answer, a dropped connection, an odd error', () => {
  for (const err of [
    answered(502, 'marketing-consent failed'), // callEdge's text for a JSON answer without `error`
    answered(503, 'Service Unavailable'),
    answered(405, 'Method not allowed'),
    answered(500, ''),
    new TypeError('Failed to fetch'),
    undefined,
  ]) assert.equal(consentErrorMessage(err), OURS)
})
