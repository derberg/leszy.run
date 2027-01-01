import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dostartuSignupId, mergesBySignup } from '../src/scrapers/dedup.js'
import { bestNameMatch, staleLink } from '../src/scrapers/index.js'
import { isDuplicatePair, groupDuplicates } from '../src/lib/duplicateGroups.js'

const row = (id, name, location, registration_url, over) => ({ id, name, location, registration_url, date: '2027-05-30', source: `s${id}`, source_id: id, ...over })
const mila = row('1', '3. Uliczna Mila / 4. Parkowa Piątka', 'Chorzów', 'https://dostartu.pl/permalink-v17700')
const masters = row('2', 'Mistrzostwa Polski Masters w Biegu Ulicz... Uliczna Mila', 'Chorzów', 'https://dostartu.pl/3-uliczna-mila-4-parkowa-piatka-v17700')

test('the id of a dostartu sign-up link', () => {
  assert.equal(dostartuSignupId(mila.registration_url), '17700')
  assert.equal(dostartuSignupId(masters.registration_url), '17700')
  assert.equal(dostartuSignupId('https://www.dostartu.pl/x-v17700/?lang=pl'), '17700')
  for (const url of ['https://dostartu.pl/', 'https://dostartu.pl/permalink-123', 'https://dostartu.pl/otwocka-dycha-vc12', 'https://example.test/x-v17700', 'https://example.test/?u=https://dostartu.pl/x-v17700', null, undefined]) {
    assert.equal(dostartuSignupId(url), null, String(url))
  }
})

test('one dostartu sign-up merges two differently named rows', () => {
  assert.equal(mergesBySignup(mila, masters), true)
  assert.equal(bestNameMatch([mila], masters)?.reason, 'dostartu-signup')
  assert.equal(bestNameMatch([row('3', masters.name, 'Chorzów', null), mila], masters)?.row.id, '1')
  assert.equal(mergesBySignup(mila, { ...masters, registration_url: 'https://dostartu.pl/inny-v17701' }), false)
  assert.equal(mergesBySignup({ ...mila, registration_url: null }, { ...masters, registration_url: null }), false)
})

test('a kids race or another distance on the same form is not merged', () => {
  const url = mila.registration_url
  assert.equal(mergesBySignup(row('1', 'Bieg Leśny', 'Radom', url), row('2', 'Bieg Leśny dla dzieci', 'Radom', url)), false)
  assert.equal(mergesBySignup(row('1', 'Bieg na 5 km', 'Radom', url), row('2', 'Bieg na 10 km', 'Radom', url)), false)
})

test('towns spelled differently neither split the merge nor hide the duplicate', () => {
  const a = row('1', 'VII Mazowiecki Bieg Świąteczny', 'Łochów', 'https://dostartu.pl/permalink-v17582')
  const b = row('2', 'VII Mazowiecki Bieg Świąteczny', 'Jerzyska', 'https://dostartu.pl/vii-mazowiecki-v17582')
  assert.equal(bestNameMatch([a], b)?.row.id, '1')
  assert.equal(staleLink(a, b), false)
  assert.equal(staleLink(a, { ...b, registration_url: null }), true)
  assert.equal(isDuplicatePair(a, b), true)
  assert.equal(groupDuplicates([a, b]).length, 1)
})
