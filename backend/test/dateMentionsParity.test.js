// dateMentions() and enricher/enricher/steps/date_mentions.py must read the
// same dates from the same text; both suites read one sample file
// (reviewer, 2026-12-14).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dateMentions, mentionsDay } from '../scripts/lib/dateMentions.js'

const SAMPLES = JSON.parse(readFileSync(fileURLToPath(new URL('../../enricher/tests/fixtures/date_mentions_samples.json', import.meta.url)), 'utf8'))

test('date formats the reviewer found unread are read', () => {
  for (const text of SAMPLES.reads) {
    assert.ok(mentionsDay(dateMentions(text), { day: 10, month: 1, year: 2027 }), JSON.stringify(text))
  }
  // Both days of a range with a Roman month.
  assert.ok(mentionsDay(dateMentions('10-11 I 2027'), { day: 11, month: 1, year: 2027 }))
})

test('prices, distances and yearless spaced pairs are not dates with a year', () => {
  assert.deepEqual(dateMentions('10 / 01'), [])
  assert.ok(!dateMentions('10 maja 25 km').some(d => d.year !== null))
  assert.ok(!dateMentions('10 sie zakończą').length)
})

test('exact outputs equal the Python twin\'s', () => {
  for (const { text, mentions } of SAMPLES.exact) assert.deepEqual(dateMentions(text), mentions, JSON.stringify(text))
})
