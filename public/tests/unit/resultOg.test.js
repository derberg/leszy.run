import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { renderResultOg } from '../../scripts/generate-result-og.js'
import { createHandler } from '../../api/result-og.js'

const event = { name: 'Wilczy Półmaraton', date: '2026-10-17' }
const individual = { name: 'Ala Nowak', bib: 7, categoryName: 'Półmaraton', kind: 'individual', status: 'final', position: 5, time: '1:32:10' }
const team = { name: 'Ala Nowak', bib: 12, categoryName: 'Sztafeta Mikołajów', kind: 'team', status: 'final', position: 2, time: null, teamName: 'Czerwone Czapki', laps: 14 }
const dns = { name: 'Jan Kowalski', bib: 3, categoryName: '10 km', kind: 'individual', status: 'dns', position: null, time: null }
const noTime = { ...individual, time: null }
const nasty = { ...individual, name: 'A <b>&"\' Bardzo Długie Imię Nazwisko-Dwuczłonowe Przeciągnięte', categoryName: 'Kategoria <&"> bardzo długa nazwa kategorii open' }
const longEvent = { name: 'Bardzo Długa Nazwa Wydarzenia Biegowego <&"> Z Dopiskiem Edycja Jubileuszowa', date: '2026-10-17' }
const CASES = { individual, team, dns, notime: noTime, nasty, dnf: { ...dns, status: 'dnf' } }

describe('renderResultOg', () => {
  for (const [name, line] of Object.entries(CASES)) {
    for (const [format, w, h] of [['link', 1200, 630], ['story', 1080, 1920]]) {
      it(`${name} ${format} is a ${w}x${h} PNG`, async () => {
        const png = await renderResultOg(line, name === 'nasty' ? longEvent : event, { format })
        const meta = await sharp(png).metadata()
        assert.equal(meta.format, 'png')
        assert.equal(meta.width, w)
        assert.equal(meta.height, h)
      })
    }
  }
})

function run(deps, url) {
  const handler = createHandler({
    loadEvent: async () => ({ id: 'e1', ...event }),
    loadSnapshot: async () => ({}),
    shareLine: () => individual,
    render: async () => Buffer.from('PNG'),
    ...deps,
  })
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(b) { this.body = b } }
  return handler({ url, headers: {} }, res).then(() => res)
}

describe('api/result-og', () => {
  it('draws the line', async () => {
    const res = await run({}, '/api/result-og?slug=bieg-testowy&nr=7')
    assert.equal(res.statusCode, 200)
    assert.equal(res.headers['Content-Type'], 'image/png')
    assert.match(res.headers['Vercel-CDN-Cache-Control'], /max-age=300, stale-while-revalidate=86400/)
    assert.equal(res.headers['Cache-Control'], 'public, max-age=300')
  })
  it('story is accepted', async () => {
    assert.equal((await run({}, '/api/result-og?slug=bieg-testowy&nr=7&v=story')).statusCode, 200)
  })
  it('anything else is the site image', async () => {
    for (const url of [
      '/api/result-og?nr=7&slug=bieg-testowy', '/api/result-og?slug=bieg-testowy&nr=07', '/api/result-og?slug=bieg-testowy&nr=1234567',
      '/api/result-og?slug=bieg-testowy&v=story&nr=7', '/api/result-og?slug=bieg-testowy&nr=7&x=1', '/api/result-og?slug=bieg-testowy&nr=abc',
      '/api/result-og?slug=bieg-testowy&nr=7&v=z', '/api/result-og?slug=bieg-testowy&nr=7&v=story&x=1',
      '/api/result-og?slug=A_B&nr=7', '/api/result-og?nr=7', '/api/result-og?slug=bieg-testowy',
    ]) {
      const res = await run({}, url)
      assert.equal(res.statusCode, 302, url)
      assert.equal(res.headers.Location, '/og-image.png')
    }
  })
  it('no line or no event is the site image', async () => {
    assert.equal((await run({ shareLine: () => null }, '/api/result-og?slug=bieg-testowy&nr=7')).statusCode, 302)
    assert.equal((await run({ loadEvent: async () => null }, '/api/result-og?slug=bieg-testowy&nr=7')).statusCode, 302)
    const res = await run({ shareLine: () => null }, '/api/result-og?slug=bieg-testowy&nr=7')
    assert.equal(res.headers['Vercel-CDN-Cache-Control'], 'max-age=5')
    assert.equal(res.headers['Cache-Control'], 'no-store')
  })
  it('an error is the site image, never cached', async () => {
    const res = await run({ loadSnapshot: async () => { throw new Error('boom') } }, '/api/result-og?slug=bieg-testowy&nr=7')
    assert.equal(res.statusCode, 302)
    assert.equal(res.headers['Cache-Control'], 'no-store')
  })
})
