import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changedKnownFields } from '../src/scrapers/index.js'
import { scrape, uploadedStatute } from '../src/scrapers/sources/dostartu.js'

const HOSTED = 'https://dostartu.pl/statute_files/17814_pl.pdf'
const answer = (contentType, status = 200) => async () =>
  new Response(null, { status, headers: contentType ? { 'content-type': contentType } : {} })

// IV Bieg Karnawałowy "Viva Las Natalin" (17814): the API named the file on 2026-12-26 at
// 07:06 UTC, the organizer uploaded it at 14:25. Until then the address served the site's shell.
test('a statute file nobody uploaded yet is no regulamin', async () => {
  assert.equal(await uploadedStatute(HOSTED, { fetchImpl: answer('text/html') }), null)
  assert.equal(await uploadedStatute(HOSTED, { fetchImpl: answer(null, 404) }), null)
})

test('an uploaded statute file keeps its address', async () => {
  assert.equal(await uploadedStatute(HOSTED, { fetchImpl: answer('application/pdf') }), HOSTED)
})

const timeout = async () => { throw new Error('timeout') }

test('no clear answer keeps the address', async () => {
  assert.equal(await uploadedStatute(HOSTED, { fetchImpl: timeout }), HOSTED)
  assert.equal(await uploadedStatute(HOSTED, { fetchImpl: answer('text/html', 503) }), HOSTED)
  assert.equal(await uploadedStatute(HOSTED, { fetchImpl: answer(null) }), HOSTED)
})

test("an organizer's own link is never checked: its regulamin may be a web page", async () => {
  const never = async () => { throw new Error('must not be fetched') }
  for (const url of ['https://klub.pl/regulamin', 'https://klub.pl/statute_files/1_pl.pdf']) {
    assert.equal(await uploadedStatute(url, { fetchImpl: never }), url)
  }
  assert.equal(await uploadedStatute(null, { fetchImpl: never }), null)
})

test('an unclear answer never looks like an upload on a known row', async () => {
  assert.equal(await uploadedStatute(HOSTED, { stored: null, fetchImpl: timeout }), null)
  assert.equal(await uploadedStatute(HOSTED, { stored: null, fetchImpl: answer('application/pdf') }), HOSTED)
})

test('only the upload queues a re-merge, not the address going away', () => {
  const columns = 'source_id, regulamin_url, distances'
  const row = (regulamin_url) => ({ source_id: '17814', regulamin_url, distances: '5 km' })
  assert.deepEqual(changedKnownFields(row(null), row(HOSTED), columns), [])
  assert.deepEqual(changedKnownFields(row(HOSTED), row(null), columns), ['regulamin_url'])
})

test('scrape() checks the statute file of every competition', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, opts = {}) => {
    const u = String(url)
    if (opts.method === 'HEAD') return answer(u === HOSTED ? 'application/pdf' : 'text/html')()
    if (u.includes('/classifications')) return Response.json({ classifications: [] })
    if (u.includes('panel=1')) return Response.json({ competitions: [] })
    return Response.json({ competitions: [17814, 17825].map((id) => (
      { id, name: `Bieg ${id}`, startedTime: '2027-01-24T10:00:00', statuteLinkPl: `statute_files/${id}_pl.pdf` })) })
  })
  const rows = await scrape()
  assert.deepEqual(rows.map((r) => r.regulamin_url), [HOSTED, null])
})
