import { test } from 'node:test'
import assert from 'node:assert/strict'
import { regulaminFromDescription } from '../src/scrapers/sources/zapisyonline.js'

// Bieg Tatara halowy (zapisyonline 1167, 2027-01-31), sampled 2026-12-14: the
// regulamin is a Google Docs address pasted as plain text into the description,
// right after a parental consent form's address. Only /files/_rules/ links were
// read, so the row had no regulamin_url.
const TATARA = `<h2 class="title">O zawodach</h2><p>Bieg Tatara - taki jak jeszcze nigdy!</p>
<p><strong>Dokumenty do pobrania:</strong></p><p>Zgoda rodzica</p>
<p>https://docs.google.com/document/d/1laORqe75CaWDRz1z5DuFgTtQOPwdoKBh0K1SM0aT7_Q/edit?usp=sharing</p>
<p>Regulamin Biegu Tatara:</p>
<p>https://docs.google.com/document/d/1NG1oOG0CCTK-7hTB-l2SCfHhcxWnLxznghmSPcEF7WU/edit?tab=t.0</p>`

test('a Google Docs regulamin pasted into the description is taken', () => {
  assert.equal(
    regulaminFromDescription(TATARA),
    'https://docs.google.com/document/d/1NG1oOG0CCTK-7hTB-l2SCfHhcxWnLxznghmSPcEF7WU/edit?tab=t.0',
  )
})

test('a linked Drive regulamin is taken from its anchor', () => {
  const html = '<p>Zgoda: <a href="https://drive.google.com/file/d/AAA/view">pobierz</a></p><p><a href="https://drive.google.com/file/d/BBB/view">Regulamin biegu</a>.</p>'
  assert.equal(regulaminFromDescription(html), 'https://drive.google.com/file/d/BBB/view')
})

test('a Google document not introduced as the regulamin is left alone', () => {
  assert.equal(regulaminFromDescription('<p>Zgoda rodzica</p><p>https://docs.google.com/document/d/X1/edit</p>'), null)
  assert.equal(regulaminFromDescription('<p>Regulamin w przygotowaniu.</p><p>Mapa: https://www.google.com/maps/x</p>'), null)
  assert.equal(regulaminFromDescription(''), null)
})
