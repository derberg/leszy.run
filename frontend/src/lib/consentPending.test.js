// Run: node --test frontend/src/lib/consentPending.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pendingAmong, pendingCount, consentDialogCopy, markOffice } from './consentPending.js'

const ada = { id: 'a', firstName: 'Ada', lastName: 'Nowak' }
const kid = { id: 'k', firstName: 'Ola', lastName: 'Nowak' }
const bob = { id: 'b', firstName: 'Bob', lastName: 'Kot' }
const gone = { id: 'g', firstName: 'Gal', lastName: 'Lis', withdrawnAt: '2026-12-06T08:00:00Z' }
const consent = { online: true, data: { a: { role: 'adult' }, k: { role: 'minor' }, g: { role: 'adult' } } }

test('pending people: only those the answer names, never a withdrawn one, nobody offline', () => {
  assert.deepEqual(pendingAmong([ada, bob, kid, gone], consent), [{ person: ada, role: 'adult' }, { person: kid, role: 'minor' }])
  assert.deepEqual(pendingAmong([ada, kid], { online: false, data: { a: { role: 'adult' } } }), [])
  assert.deepEqual(pendingAmong([ada], undefined), [])
  assert.equal(pendingCount([ada, bob, kid, gone], consent), 2)
  assert.equal(pendingCount([ada], { online: false, data: consent.data }), 0)
})

test('copy for one adult', () => {
  const c = consentDialogCopy([{ person: ada, role: 'adult' }])
  assert.equal(c.title, 'Brak zgody zawodnika')
  assert.equal(c.text, 'Ada Nowak nie zaakceptował(a) regulaminu i informacji o danych. Bez tego nie pojawi się w publicznych wynikach. Czy podpisał(a) je na papierze w biurze?')
  assert.equal(c.office, 'Podpisał(a) w biurze')
  assert.equal(c.skip, 'Zamelduj bez zgody')
  assert.deepEqual(c.list, [])
})

test('copy for one child names the parent or guardian as the one who signs', () => {
  const c = consentDialogCopy([{ person: kid, role: 'minor' }])
  assert.equal(c.text, 'Ola Nowak (dziecko): rodzic lub opiekun nie zaakceptował(a) regulaminu i informacji o danych. Bez tego dziecko nie pojawi się w publicznych wynikach. Czy rodzic lub opiekun podpisał(a) je na papierze w biurze?')
  assert.equal(c.title, 'Brak zgody opiekuna')
  assert.equal(c.office, 'Podpisano w biurze')
})

test('copy for several lists them, a child marked', () => {
  const c = consentDialogCopy([{ person: ada, role: 'adult' }, { person: kid, role: 'minor' }])
  assert.equal(c.text, 'Te osoby nie zaakceptowały regulaminu i informacji o danych (za dziecko: rodzic lub opiekun). Bez tego nie pojawią się w publicznych wynikach. Czy podpisały je na papierze w biurze?')
  assert.deepEqual(c.list, [{ id: 'a', name: 'Ada Nowak', minor: false }, { id: 'k', name: 'Ola Nowak', minor: true }])
  assert.equal(c.office, 'Podpisali w biurze')
  const adults = consentDialogCopy([{ person: ada, role: 'adult' }, { person: bob, role: 'adult' }])
  assert.equal(adults.text, 'Te osoby nie zaakceptowały regulaminu i informacji o danych. Bez tego nie pojawią się w publicznych wynikach. Czy podpisały je na papierze w biurze?')
})

test('office: each person marked in turn; already signed (409) counts as done; other failures are named', async () => {
  const calls = []
  const call = async (id) => {
    calls.push(id)
    if (id === 'k') { const e = new Error('To zgłoszenie nie czeka na akceptację regulaminu.'); e.status = 409; throw e }
    if (id === 'b') { const e = new Error('Brak połączenia'); e.status = 503; throw e }
    return { consentState: 'office' }
  }
  const out = await markOffice([{ person: ada, role: 'adult' }, { person: kid, role: 'minor' }, { person: bob, role: 'adult' }], call)
  assert.deepEqual(calls, ['a', 'k', 'b'])
  assert.deepEqual(out.failed, ['Bob Kot: Brak połączenia'])
})
