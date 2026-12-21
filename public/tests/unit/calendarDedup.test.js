import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dedup } from '../../src/lib/calendarDedup.js'

test('a kids race is never hidden as a duplicate of the main race of its day', () => {
  const rows = [
    { name: 'Szczeciński Bieg Noworoczny 2027', date: '2027-01-01', location: 'Szczecin' },
    { name: 'Szczeciński Bieg Noworoczny Dzieci 2027', date: '2027-01-01', location: 'Szczecin' },
    { name: 'Szczeciński Bieg Noworoczny 2027 ', date: '2027-01-01', location: 'Szczecin' },
  ]
  assert.deepEqual(dedup(rows).map(r => r.name), rows.slice(0, 2).map(r => r.name))
})
