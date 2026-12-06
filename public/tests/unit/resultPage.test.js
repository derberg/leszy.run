import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHandler } from '../../api/result-page.js'

const shell = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')
const GUN = '2026-10-17T09:00:00Z'
const snapshot = {
  categories: [{ id: 'c1', name: '10 km' }], checkpoints: [], checkpointCategories: [],
  raceRuns: [{ id: 'run', category_id: 'c1', status: 'finished', started_at: GUN, created_at: GUN }],
  participants: [{ id: 'p1', category_id: 'c1', bib_number: 7, first_name: 'Ala', last_name: 'Nowak' }],
  results: [{ id: 'r1', race_run_id: 'run', participant_id: 'p1', status: 'finished', finish_time: 'f', start_time: GUN, duration_ms: 1000000, gun_duration_ms: 1001000 }],
  observations: [], teams: null,
}
const event = { id: 'e1', name: 'Bieg Testowy', date: '2026-10-17' }

function run(deps, url) {
  const calls = { loadSnapshot: 0 }
  const handler = createHandler({
    loadShell: () => shell,
    loadEvent: async () => event,
    loadSnapshot: async () => { calls.loadSnapshot++; return snapshot },
    readEventFields: async () => ({ name: 'Bieg Testowy', date: '2026-10-17', location: 'Lesko', description: '', noindex: false, distances: [], charity: null, tags: [] }),
    ...deps,
  })
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(b) { this.body = b } }
  return handler({ url, headers: { host: 'www.leszy.run' } }, res).then(() => ({ res, calls }))
}
const ogTitle = html => /<meta property="og:title" content="([^"]*)"/.exec(html)?.[1]

describe('api/result-page', () => {
  it('puts the runner into the preview', async () => {
    const { res } = await run({}, '/api/result-page?slug=bieg-testowy&nr=7')
    assert.equal(res.statusCode, 200)
    assert.match(ogTitle(res.body), /^Ala Nowak — 1\. miejsce, 0:16:41 \| Bieg Testowy$/)
    assert.match(res.headers['Vercel-CDN-Cache-Control'], /max-age=60, stale-while-revalidate=600/)
  })
  it('a bad slug or bib gets the plain shell without a lookup', async () => {
    for (const url of ['/api/result-page?slug=A_B&nr=7', '/api/result-page?slug=bieg-testowy&nr=abc', '/api/result-page?slug=bieg-testowy&nr=1234567', '/api/result-page?nr=7']) {
      const { res, calls } = await run({}, url)
      assert.equal(res.body, shell)
      assert.equal(calls.loadSnapshot, 0)
    }
  })
  it('an unknown bib falls back to the event preview', async () => {
    const { res } = await run({}, '/api/result-page?slug=bieg-testowy&nr=99')
    assert.match(ogTitle(res.body), /Bieg Testowy — 17 października 2026/)
    assert.equal(res.headers['Vercel-CDN-Cache-Control'], 'max-age=5')
    assert.equal(res.headers['Cache-Control'], 'no-store')
  })
  it('an unknown event or no event fields gives the plain shell', async () => {
    const a = await run({ loadEvent: async () => null, readEventFields: async () => null }, '/api/result-page?slug=bieg-testowy&nr=7')
    assert.equal(a.res.body, shell)
    assert.equal(a.res.headers['Vercel-CDN-Cache-Control'], 'max-age=5')
    assert.equal(a.res.headers['Cache-Control'], 'no-store')
  })
  it('a failing loader gives the shell, never cached', async () => {
    const { res } = await run({ loadSnapshot: async () => { throw new Error('boom') } }, '/api/result-page?slug=bieg-testowy&nr=7')
    assert.equal(res.statusCode, 200)
    assert.equal(res.body, shell)
    assert.equal(res.headers['Cache-Control'], 'no-store')
    assert.equal(res.headers['Vercel-CDN-Cache-Control'], undefined)
  })
})
