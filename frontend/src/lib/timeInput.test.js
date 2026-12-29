import test from 'node:test'
import assert from 'node:assert/strict'
import { withColons, clockParts, finishFromClock, clockText, elapsedText } from './timeInput.js'

test('digits get their colons and nothing after the seconds', () => {
  assert.equal(withColons('1'), '1')
  assert.equal(withColons('101'), '10:1')
  assert.equal(withColons('10:15:029'), '10:15:02')
  assert.equal(withColons(''), '')
})

test('only a complete, possible time is a time', () => {
  assert.deepEqual(clockParts('10:15:02'), [10, 15, 2])
  assert.deepEqual(clockParts('10:15'), [10, 15, 0])
  assert.deepEqual(clockParts('8:05:30'), [8, 5, 30])
  assert.deepEqual(clockParts('8:05'), [8, 5, 0])
  for (const bad of ['', '10:1', '24:00:00', '10:60:00', '10:15:0', '8:5', '24:00']) assert.equal(clockParts(bad), null, bad)
})

test('the typed finish falls on the day of the start; an unchanged second keeps its ms', () => {
  const startTime = new Date(2026, 9, 17, 10, 0, 0).toISOString()
  const finishTime = new Date(2026, 9, 17, 11, 2, 3, 456).toISOString()
  assert.equal(finishFromClock('11:02:03', { startTime, finishTime }), finishTime)
  assert.equal(finishFromClock('11:02:04', { startTime, finishTime }), new Date(2026, 9, 17, 11, 2, 4).toISOString())
  assert.equal(finishFromClock('11:02', { startTime }), new Date(2026, 9, 17, 11, 2, 0).toISOString())
  assert.equal(clockText(finishTime), '11:02:03')
})

test('elapsed time never goes below zero', () => {
  const t = Date.parse('2026-10-17T10:00:00Z')
  assert.equal(elapsedText('2026-10-17T10:00:00Z', t + 3_725_900), '1:02:05')
  assert.equal(elapsedText('2026-10-17T10:00:00Z', t - 5000), '0:00:00')
})
