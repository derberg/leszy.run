import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { SIGNUP_HOSTS, offersRegistration } from '../scripts/lib/verify-url.js'

// SIGNUP_HOSTS mirrors FORM_HOSTS + PLATFORM_HOSTS in the enricher's
// discover.py. They drifted (reviewer, 2026-12-14): raceresult.com was only
// here, and Python counted any docs.google.com page as a form. This test reads
// the Python source so the two lists cannot drift again.
const PY = readFileSync(fileURLToPath(new URL('../../enricher/enricher/steps/discover.py', import.meta.url)), 'utf8')

function pyTuple(name) {
  const m = new RegExp(`^${name} = \\(([\\s\\S]*?)\\n\\)`, 'm').exec(PY)
  assert.ok(m, `${name} not found in discover.py`)
  return [...m[1].matchAll(/"([^"]+)"/g)].map(x => x[1])
}

test('the sign-up host list equals the enricher\'s', () => {
  assert.deepEqual([...SIGNUP_HOSTS].sort(), [...pyTuple('FORM_HOSTS'), ...pyTuple('PLATFORM_HOSTS')].sort())
})

test('only a Google Docs form is a sign-up host', () => {
  const text = 'Opis trasy biegu. '.repeat(40)
  assert.equal(offersRegistration('https://docs.google.com/document/d/abc/edit', text), false)
  assert.equal(offersRegistration('https://docs.google.com/forms/d/e/abc/viewform', text), true)
  assert.equal(offersRegistration('https://my.raceresult.com/123/', text), true)
})
