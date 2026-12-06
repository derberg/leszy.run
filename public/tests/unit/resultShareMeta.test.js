import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { injectResultMeta } from '../../src/lib/resultShare.js'

const shell = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')
const event = { name: 'Wilczy Półmaraton 2026', date: '2026-10-17', location: 'Zabrze' }
const final = { name: 'Ala N.', bib: 12, categoryName: '21 km', kind: 'individual', status: 'final', position: 3, time: '1:25:10' }

function meta(html, attr, key) {
  const m = new RegExp(`<meta ${attr}="${key}" content="([^"]*)"`).exec(html)
  return m && m[1]
}

describe('injectResultMeta description', () => {
  it('drops the empty parts', () => {
    const html = injectResultMeta(shell, { ...final, categoryName: null }, { name: 'Bieg', date: '', location: '' }, 'b')
    assert.equal(meta(html, 'property', 'og:description'), 'Bieg. Pomiar czasu i wyniki: LESZY.RUN')
  })
  it('keeps the LESZY.RUN reference when the rest is long', () => {
    const html = injectResultMeta(shell, final, { ...event, name: 'X'.repeat(400) }, 'b')
    const d = meta(html, 'property', 'og:description')
    assert.ok(d.length <= 300)
    assert.ok(d.endsWith('Pomiar czasu i wyniki: LESZY.RUN'))
  })
})

describe('injectResultMeta', () => {
  it('sets every preview tag for a finisher', () => {
    const html = injectResultMeta(shell, final, event, 'wilczy')
    const title = 'Ala N. — 3. miejsce, 1:25:10 | Wilczy Półmaraton 2026'
    assert.match(html, new RegExp(`<title>${title}</title>`))
    assert.equal(meta(html, 'property', 'og:title'), title)
    assert.equal(meta(html, 'twitter', 'twitter:title') ?? meta(html, 'name', 'twitter:title'), title)
    assert.equal(meta(html, 'property', 'og:description'), '21 km · Wilczy Półmaraton 2026, 17 października 2026, Zabrze. Pomiar czasu i wyniki: LESZY.RUN')
    assert.equal(meta(html, 'property', 'og:url'), 'https://www.leszy.run/events/wilczy/results?nr=12')
    assert.equal(meta(html, 'property', 'og:image'), 'https://www.leszy.run/api/result-og?slug=wilczy&amp;nr=12')
    assert.equal(meta(html, 'name', 'robots'), 'noindex, follow')
    assert.match(html, /<link rel="canonical" href="https:\/\/www\.leszy\.run\/events\/wilczy\/results"/)
  })
  it('carries no bib outside the URLs', () => {
    const html = injectResultMeta(shell, { ...final, bib: 4711 }, event, 'wilczy')
    for (const key of ['og:title', 'og:description']) assert.ok(!meta(html, 'property', key).includes('4711'))
    assert.ok(!/<title>[^<]*4711/.test(html))
  })
  it('escapes the name', () => {
    const html = injectResultMeta(shell, { ...final, name: 'A"<b>&' }, event, 'wilczy')
    assert.ok(meta(html, 'property', 'og:title').startsWith('A&quot;&lt;b&gt;&amp; — '))
    assert.ok(!html.includes('<b>&'))
  })
  it('DNS, DNF and DSQ carry no time', () => {
    for (const status of ['dns', 'dnf', 'dsq']) {
      const html = injectResultMeta(shell, { ...final, status, position: null, time: null }, event, 'wilczy')
      assert.equal(meta(html, 'property', 'og:title'), `Ala N. — ${status.toUpperCase()} | Wilczy Półmaraton 2026`)
    }
  })
  it('a final without a time omits it', () => {
    const html = injectResultMeta(shell, { ...final, time: null }, event, 'wilczy')
    assert.equal(meta(html, 'property', 'og:title'), 'Ala N. — 3. miejsce | Wilczy Półmaraton 2026')
  })
  it('teams show laps, or DNF', () => {
    const team = { ...final, kind: 'team', teamName: 'Wilki', laps: 14, time: null }
    assert.equal(meta(injectResultMeta(shell, team, event, 's-lug'), 'property', 'og:title'), 'Wilki — 3. miejsce, 14 okr. | Wilczy Półmaraton 2026')
    const dnf = { ...team, status: 'dnf', position: null }
    assert.equal(meta(injectResultMeta(shell, dnf, event, 's-lug'), 'property', 'og:title'), 'Wilki — DNF | Wilczy Półmaraton 2026')
  })
})
