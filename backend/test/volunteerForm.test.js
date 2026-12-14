import { test } from 'node:test'
import assert from 'node:assert/strict'
import { looksVolunteerForm } from '../src/scrapers/index.js'

// "Wolontariat - Turbacz Winter Trail 2025" (b4sport) was a volunteer sign-up
// form published as a race (2026-12-14). A race named for its volunteers is
// still a race (reviewer, 2026-12-14), so only a name that STARTS with the
// volunteer word is dropped.
test('a volunteer sign-up form is dropped, a race named for volunteers is kept', () => {
  assert.equal(looksVolunteerForm('Wolontariat - Turbacz Winter Trail 2025'), true)
  assert.equal(looksVolunteerForm('  Wolontariusze Maratonu Warszawskiego'), true)
  assert.equal(looksVolunteerForm('Bieg Wolontariatu'), false)
  assert.equal(looksVolunteerForm('Bieg Wolontariuszy 5 km'), false)
  assert.equal(looksVolunteerForm(null), false)
})
