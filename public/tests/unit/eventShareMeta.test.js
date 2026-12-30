import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { voucherShareImage } from '../../src/lib/eventShareMeta.js'
import { eventShareFields, injectShareMeta, isEventSlug, polishDate, readEventShareFields, shortBlurb, competitionTags } from '../../src/lib/eventShareMeta.js'

const shell = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')

const registration = {
  name: 'NieboCross 2027',
  eventDate: '2027-04-18',
  town: { label: 'Nieborowice' },
  description: 'Wydarzenie charytatywne "pamięci" <Marka>.',
  listed: false,
  isCharity: true,
  charityGoal: 'OTOZ Animals',
  competitions: [
    { distanceLabel: '3 km', discipline: 'run', kind: 'individual' },
    { distanceLabel: '9 km', discipline: 'nw', kind: 'individual' },
    { distanceLabel: '3 km', discipline: 'run', kind: 'team' },
    { discipline: 'run', isKids: true },
  ],
}

function meta(html, attr, key) {
  const m = new RegExp(`<meta ${attr}="${key}" content="([^"]*)"`).exec(html)
  return m && m[1]
}

describe('eventShareFields', () => {
  it('reads a registration event', () => {
    assert.deepEqual(eventShareFields(registration, null), {
      name: 'NieboCross 2027', date: '2027-04-18', location: 'Nieborowice',
      description: 'Wydarzenie charytatywne "pamięci" <Marka>.', noindex: true, distances: ['3 km', '9 km'],
      charity: 'OTOZ Animals', tags: ['BIEG', 'NORDIC WALKING', 'DZIECI', 'DRUŻYNY'],
    })
  })
  it('says nothing about charity for an ordinary event', () => {
    assert.equal(eventShareFields({ ...registration, isCharity: false }, null).charity, null)
    assert.equal(eventShareFields({ ...registration, charityGoal: null }, null).charity, '')
  })
  it('falls back to a public or unlisted events row', () => {
    const row = { name: 'NieboCross', date: '2026-04-12', location: 'Nieborowice', visibility: 'public' }
    assert.equal(eventShareFields(null, row).noindex, false)
    assert.equal(eventShareFields(null, { ...row, visibility: 'unlisted' }).noindex, true)
  })
  it('gives nothing for a private row or no row', () => {
    assert.equal(eventShareFields(null, { name: 'Szkic', visibility: 'private' }), null)
    assert.equal(eventShareFields(null, undefined), null)
  })
})

describe('injectShareMeta', () => {
  const html = injectShareMeta(shell, eventShareFields(registration, null), 'niebocross-2027')

  it('replaces the homepage title and preview with the event', () => {
    const title = 'NieboCross 2027 — 18 kwietnia 2027 — Leszy.run'
    assert.match(html, new RegExp(`<title>${title}</title>`))
    assert.equal(meta(html, 'property', 'og:title'), title)
    assert.equal(meta(html, 'name', 'twitter:title'), title)
    assert.equal(meta(html, 'property', 'og:url'), 'https://www.leszy.run/events/niebocross-2027')
    assert.equal(meta(html, 'property', 'og:image'), 'https://www.leszy.run/api/event-og?slug=niebocross-2027')
    assert.equal(meta(html, 'name', 'twitter:image'), 'https://www.leszy.run/api/event-og?slug=niebocross-2027')
    assert.match(html, /<link rel="canonical" href="https:\/\/www.leszy.run\/events\/niebocross-2027"/)
    assert.doesNotMatch(html, /content="Leszy.run — Pomiar czasu/)
  })
  it('escapes the organizer text', () => {
    assert.equal(meta(html, 'property', 'og:description'),
      'NieboCross 2027 — Nieborowice — 18 kwietnia 2027. Wydarzenie charytatywne &quot;pamięci&quot; &lt;Marka&gt;.')
  })
  it('keeps an unlisted event out of search', () => {
    assert.equal(meta(html, 'name', 'robots'), 'noindex, follow')
    const listed = injectShareMeta(shell, { ...eventShareFields(registration, null), noindex: false }, 'niebocross-2027')
    assert.equal(meta(listed, 'name', 'robots'), 'index, follow')
  })
  it('?z=1, the link a runner shares: banner image, „Zapisz się też!”, og:url keeps the parameter', () => {
    const z = injectShareMeta(shell, eventShareFields(registration, null), 'niebocross-2027', { signedUp: true })
    assert.equal(meta(z, 'property', 'og:title'), 'Jestem na liście startowej: NieboCross 2027 — 18 kwietnia 2027')
    assert.match(meta(z, 'property', 'og:description'), /^Zapisz się też! NieboCross 2027 — Nieborowice — 18 kwietnia 2027\. /)
    assert.equal(meta(z, 'property', 'og:image'), 'https://www.leszy.run/api/event-og?slug=niebocross-2027&amp;v=z')
    assert.equal(meta(z, 'property', 'og:url'), 'https://www.leszy.run/events/niebocross-2027?z=1')
    assert.match(z, /<link rel="canonical" href="https:\/\/www.leszy.run\/events\/niebocross-2027"/)
  })
  it('leaves the app bundle alone', () => {
    const scripts = s => s.match(/<script[^>]*src="[^"]*"/g)
    assert.deepEqual(scripts(html), scripts(shell))
  })
})

describe('helpers', () => {
  it('cuts a description at a word', () => {
    assert.equal(shortBlurb('Krótki opis.', 160), 'Krótki opis.')
    assert.equal(shortBlurb('Bieg  w\nlesie pod miastem, dla wszystkich', 30), 'Bieg w lesie pod miastem…')
    assert.ok(shortBlurb('x'.repeat(400), 160).length <= 160)
  })
  it('names kinds of entry, never each competition', () => {
    assert.deepEqual(competitionTags([{ discipline: 'nw' }, { discipline: 'nw' }]), ['NORDIC WALKING'])
    assert.deepEqual(competitionTags(undefined), [])
  })
  it('formats a Polish date', () => {
    assert.equal(polishDate('2027-04-18'), '18 kwietnia 2027')
    assert.equal(polishDate(''), '')
  })
  it('accepts only a slug', () => {
    assert.equal(isEventSlug('niebocross-2027'), true)
    assert.equal(isEventSlug('Niebo'), false)
    assert.equal(isEventSlug('a/../b'), false)
  })
})

describe('readEventShareFields', () => {
  function client({ registration = null, rows = [] }) {
    return {
      rpc: async () => ({ data: registration, error: null }),
      from: () => {
        const b = { select: () => b, eq: () => b, limit: async () => ({ data: rows, error: null }) }
        return b
      },
    }
  }
  it('prefers the registration document', async () => {
    assert.equal((await readEventShareFields(client({ registration }), 'x')).name, 'NieboCross 2027')
  })
  it('falls back to the events row', async () => {
    const rows = [{ name: 'Stary bieg', date: '2026-04-12', location: 'X', visibility: 'public' }]
    assert.equal((await readEventShareFields(client({ rows }), 'x')).name, 'Stary bieg')
  })
})

describe('injectShareMeta: the gift voucher page (/events/<slug>/voucher)', () => {
  const fields = eventShareFields(registration, null)
  const html = injectShareMeta(shell, fields, 'niebocross-2027', { voucher: true })

  it('has the page title, its own address and the voucher image', () => {
    assert.match(html, /<title>Voucher w prezencie — NieboCross 2027 — Leszy\.run<\/title>/)
    assert.equal(meta(html, 'property', 'og:url'), 'https://www.leszy.run/events/niebocross-2027/voucher')
    assert.match(html, /<link rel="canonical" href="https:\/\/www\.leszy\.run\/events\/niebocross-2027\/voucher"/)
    assert.match(meta(html, 'property', 'og:image'), /^https:\/\/www\.leszy\.run\/api\/event-og\?slug=niebocross-2027&amp;v=voucher&amp;o=(swieta|prezent|walentynki)$/)
    assert.equal(meta(html, 'name', 'twitter:image'), meta(html, 'property', 'og:image'))
    assert.match(meta(html, 'property', 'og:description'), /^Kup voucher na start w zawodach NieboCross 2027 w prezencie/)
  })

  it('keeps an unlisted event out of search', () => {
    assert.equal(meta(html, 'name', 'robots'), 'noindex, follow')
  })

  it('names the season in the image address, so a cached Christmas image is not reused in January', () => {
    assert.equal(voucherShareImage('x-1', new Date('2026-12-22T10:00:00Z')), 'https://www.leszy.run/api/event-og?slug=x-1&v=voucher&o=swieta')
    assert.equal(voucherShareImage('x-1', new Date('2027-01-05T10:00:00Z')), 'https://www.leszy.run/api/event-og?slug=x-1&v=voucher&o=prezent')
  })

  it('vercel.json sends /events/<slug>/voucher to event-page and gives event-og the voucher art', () => {
    const vercel = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'))
    const rule = vercel.rewrites.find((r) => r.source === '/events/:slug/voucher')
    assert.equal(rule?.destination, '/api/event-page?slug=:slug&voucher=1')
    // Before the catch-all that would serve the bare shell.
    assert.ok(vercel.rewrites.indexOf(rule) < vercel.rewrites.findIndex((r) => r.source.startsWith('/(events|profil')))
    // The scene is drawn from the logo with its name and the occasions' overlays (scripts/voucherScene.js).
    assert.match(vercel.functions['api/event-og.js'].includeFiles, /public\/logo-z-napisem\.svg/)
    assert.match(vercel.functions['api/event-og.js'].includeFiles, /scripts\/voucher-art\/\*\.svgfrag/)
  })
})

describe('SH-88 injectShareMeta: the shop page (/events/<slug>/sklep)', () => {
  const html = injectShareMeta(shell, { ...eventShareFields(registration, null), noindex: false, shopOpen: true }, 'niebocross-2027', { shop: true })

  it('has the shop title, its own address, the race image and the pickup rule, and is never indexed', () => {
    assert.match(html, /<title>Sklepik — NieboCross 2027 — Leszy\.run<\/title>/)
    assert.equal(meta(html, 'property', 'og:title'), 'Sklepik — NieboCross 2027 — Leszy.run')
    assert.equal(meta(html, 'property', 'og:url'), 'https://www.leszy.run/events/niebocross-2027/sklep')
    assert.match(html, /<link rel="canonical" href="https:\/\/www\.leszy\.run\/events\/niebocross-2027\/sklep"/)
    assert.equal(meta(html, 'property', 'og:image'), 'https://www.leszy.run/api/event-og?slug=niebocross-2027')
    assert.match(meta(html, 'property', 'og:description'), /Tylko odbiór na miejscu\. Nie wysyłamy zamówień\./)
    assert.equal(meta(html, 'name', 'robots'), 'noindex, follow')
  })

  it('vercel.json sends /events/<slug>/sklep to event-page before the catch-all', () => {
    const vercel = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'))
    const rule = vercel.rewrites.find((r) => r.source === '/events/:slug/sklep')
    assert.equal(rule?.destination, '/api/event-page?slug=:slug&shop=1')
    assert.ok(vercel.rewrites.indexOf(rule) < vercel.rewrites.findIndex((r) => r.source.startsWith('/(events|profil')))
  })
})
