import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isBannedSeries } from '../src/lib/bannedSeries.js'

test('every spelling of the Herbaciany Domek run is banned', () => {
  for (const name of [
    'Bieg do Herbacianego Domku #367',
    'Bieg do Herbacianego Domku # 366',
    '365 Bieg do Herbacianego Domku',
    'Herbatka u Tadka czyli Bieg do herbacian...',
    'Herbatka u Tadka, czyli Bieg do Herbacia...',
    'Herbatka u Tadka #339',
  ]) assert.equal(isBannedSeries(name), true, name)
})

test('other races are not', () => {
  for (const name of ['Bieg Herbaciany', 'Bieg do Domku Myśliwskiego', 'Bieg Zaślubinowy', '', null, undefined]) {
    assert.equal(isBannedSeries(name), false, String(name))
  }
})

test('the merge drops a banned series as junk', () => {
  const merge = readFileSync(new URL('../src/scrapers/index.js', import.meta.url), 'utf8')
  assert.match(merge, /const isBanned = isBannedSeries\(raw\.name\)/)
  assert.equal(merge.match(/isWtorkiJunk \|\| isBanned \|\| isPlaceholder/g)?.length, 2)
})
