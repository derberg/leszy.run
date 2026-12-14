import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collectRegulaminDocLinks, attributableCandidates } from '../scripts/lib/registration-page-regulamin.js'

// 2026-12-14: Turbacz Summer Trail (2027-07-03) got the Turbacz Winter Trail
// 2027 regulamin off the organizer's b4sport page. The section named two of the
// row's three words, and nothing on the page named the summer race at all.
const WINTER_ONLY = `<html><body>
  <ul>
    <li><a href="#">Turbacz Winter Trail 2027</a>
      <ul><li><a href="https://b4sportonline.pl/users-folder/9/files/abc.pdf">Regulamin</a></li></ul>
    </li>
  </ul></body></html>`

const ROW = { name: 'Turbacz Summer Trail', date: '2027-07-03', location: 'Nowy Targ' }

test('a section naming another edition of the series is not this row', () => {
  const links = collectRegulaminDocLinks(WINTER_ONLY, 'https://b4sportonline.pl/turbacz_trail/')
  assert.equal(links.length, 1)
  assert.deepEqual(attributableCandidates(links, ROW), [])
})

test('a section naming every word of the row is still claimed', () => {
  const summer = WINTER_ONLY.replace('Winter', 'Summer')
  const links = collectRegulaminDocLinks(summer, 'https://b4sportonline.pl/turbacz_trail/')
  assert.equal(attributableCandidates(links, ROW).length, 1)
})

test('a section missing a word but adding nothing of its own is still claimed', () => {
  // The row's name carries a word the page does not use; the section names no
  // other race, so it stays ours.
  const short = WINTER_ONLY.replace('Turbacz Winter Trail 2027', 'Turbacz Trail 2027')
  const links = collectRegulaminDocLinks(short, 'https://b4sportonline.pl/turbacz_trail/')
  assert.equal(attributableCandidates(links, ROW).length, 1)
})
