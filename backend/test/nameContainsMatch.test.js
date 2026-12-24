import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bestNameMatch } from '../src/scrapers/index.js'

// Real scraper rows measured on 2026-12-24.
const row = (id, name, location) => ({ id, name, location })
const chwaszczynska = row('786', 'Rozbiegaj się w Chwaszczynie - X Chwaszczyńska 10', 'Chwaszczyno')
const memorial = row('787', 'IV Memoriał Jacka Bandurskiego na 5 km', 'Chwaszczyno')

test('a short name that stands whole inside the longer one is the same race', () => {
  const short = row('91812', 'X Chwaszczyńska 10', 'Chwaszczyno')
  assert.equal(bestNameMatch([memorial, chwaszczynska], short)?.row.id, '786')
  assert.equal(bestNameMatch([short], chwaszczynska)?.row.id, '91812')
  assert.equal(bestNameMatch([row('772', 'Pobiegnij nad Bałtykiem - XII Krokowska 10', 'Białogóra')], row('91788', 'XII Krokowska 10', 'Białogóra'))?.row.id, '772')
})

test('another race of the same day and town is not', () => {
  assert.equal(bestNameMatch([memorial], row('91812', 'X Chwaszczyńska 10', 'Chwaszczyno')), null)
  assert.equal(bestNameMatch([chwaszczynska], memorial), null)
})

test('the numeral, the number and the town must agree, and one word is not enough', () => {
  assert.equal(bestNameMatch([chwaszczynska], row('1', 'IX Chwaszczyńska 10', 'Chwaszczyno')), null)
  assert.equal(bestNameMatch([chwaszczynska], row('1', 'X Chwaszczyńska 5', 'Chwaszczyno')), null)
  assert.equal(bestNameMatch([chwaszczynska], row('1', 'X Chwaszczyńska 10', 'Radom')), null)
  assert.equal(bestNameMatch([chwaszczynska], row('1', 'X Chwaszczyńska 10', null)), null)
  assert.equal(bestNameMatch([chwaszczynska], row('1', 'Chwaszczyńska', 'Chwaszczyno')), null)
})
