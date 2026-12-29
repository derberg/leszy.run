import { test } from 'node:test'
import assert from 'node:assert/strict'
import { uploadedStatute } from '../src/scrapers/sources/dostartu.js'

const HOSTED = 'https://dostartu.pl/statute_files/17814_pl.pdf'
const answer = (contentType, status = 200) => async () =>
  new Response(null, { status, headers: contentType ? { 'content-type': contentType } : {} })

// IV Bieg Karnawałowy "Viva Las Natalin" (17814): the API named the file on 2026-12-26 at
// 07:06 UTC, the organizer uploaded it at 14:25. Until then the address served the site's shell.
test('a statute file nobody uploaded yet is no regulamin', async () => {
  assert.equal(await uploadedStatute(HOSTED, answer('text/html')), null)
  assert.equal(await uploadedStatute(HOSTED, answer(null, 404)), null)
})

test('an uploaded statute file keeps its address', async () => {
  assert.equal(await uploadedStatute(HOSTED, answer('application/pdf')), HOSTED)
})

test('no clear answer keeps the address', async () => {
  assert.equal(await uploadedStatute(HOSTED, async () => { throw new Error('timeout') }), HOSTED)
  assert.equal(await uploadedStatute(HOSTED, answer('text/html', 503)), HOSTED)
  assert.equal(await uploadedStatute(HOSTED, answer(null)), HOSTED)
})

test("an organizer's own link is never checked: its regulamin may be a web page", async () => {
  const never = async () => { throw new Error('must not be fetched') }
  for (const url of ['https://klub.pl/regulamin', 'https://klub.pl/statute_files/1_pl.pdf']) {
    assert.equal(await uploadedStatute(url, never), url)
  }
  assert.equal(await uploadedStatute(null, never), null)
})
