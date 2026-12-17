import { test } from 'node:test'
import assert from 'node:assert/strict'
import { priceUpdate, atestUpdate } from '../src/lib/publishOwnRecord.js'
import { regulaminUrlUpdate } from '../src/lib/publishRegulamin.js'

const ce = (over = {}) => ({ source: 'elektronicznezapisy', source_id: '14248', price_from: 70, price_to: 90, atest: null, locked_fields: [], ...over })
const own = (over = {}) => ({ source: 'elektronicznezapisy', source_id: '14248', ...over })
const other = (over = {}) => ({ source: 'plustiming', source_id: 'x', ...over })

test('the own record replaces the price', () => {
  assert.deepEqual(priceUpdate(ce(), own({ price_from: 89, price_to: 125 })).upd, { price_from: 89, price_to: 125 })
})

test('another matched record never replaces the price: one row no longer flips between records', () => {
  // Poznański Bieg Niepodległości, 2026-12-17: four records wrote 89/125, 89/200,
  // 60/80 and 70/90 in one run; the last one won, every day.
  const r = priceUpdate(ce(), other({ price_from: 60, price_to: 80 }))
  assert.deepEqual(r.upd, {})
  assert.deepEqual(r.skipped.map((s) => s.reason), ['already_populated', 'already_populated'])
})

test('another record fills an empty price, and 0 counts as a price', () => {
  assert.deepEqual(priceUpdate(ce({ price_from: null, price_to: null }), other({ price_from: 30, price_to: 40 })).upd, { price_from: 30, price_to: 40 })
  assert.deepEqual(priceUpdate(ce({ price_from: 0, price_to: 0 }), other({ price_from: 30, price_to: 40 })).upd, {})
})

test('a locked price stays, and a missing incoming price changes nothing', () => {
  assert.deepEqual(priceUpdate(ce({ locked_fields: ['price_from'] }), own({ price_from: 1, price_to: 90 })).upd, {})
  assert.deepEqual(priceUpdate(ce(), own({ price_from: null, price_to: undefined })).upd, {})
})

test('the own record decides the atest, taking it away included', () => {
  const a = [{ km: 10, source: 'register', certified_on: '2022-10-25' }]
  assert.deepEqual(atestUpdate(ce(), own({ atest: a })).upd, { atest: a })
  assert.deepEqual(atestUpdate(ce({ atest: a }), own({ atest: null })).upd, { atest: null })
})

test('another record only fills an empty atest and never takes one away', () => {
  const a = [{ km: 5, source: 'register', certified_on: '2023-10-24' }]
  assert.deepEqual(atestUpdate(ce({ atest: a }), other({ atest: null })).upd, {})
  assert.deepEqual(atestUpdate(ce(), other({ atest: a })).upd, { atest: a })
  assert.deepEqual(atestUpdate(ce({ atest: a, locked_fields: ['atest'] }), own({ atest: null })).upd, {})
})

test('a regulamin link without http(s) never reaches the row', () => {
  // XLI Bieg o Srebrne Czółenko: scraper_all held the address without its scheme.
  const row = { source: 'b4sport', source_id: '1', regulamin_url: 'https://swp-zg.pl/r.pdf', locked_fields: [] }
  const r = regulaminUrlUpdate(row, { source: 'b4sport', source_id: '1', regulamin_url: 'swp-zg.pl/r.pdf' })
  assert.deepEqual(r.upd, {})
  assert.equal(r.skipped[0].reason, 'invalid_url')
  assert.deepEqual(regulaminUrlUpdate({ ...row, regulamin_url: null }, { source: 'x', source_id: '2', regulamin_url: 'swp-zg.pl/r.pdf' }).upd, {})
})
